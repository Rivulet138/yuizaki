import { io, type Socket } from 'socket.io-client';
import { type Ref, ref } from 'vue';
import { logger } from '../logger';
import { SocketEvents } from '../../shared/runtimeProtocol';
import {
  API_ORIGIN,
  getBackendAuthToken,
  refreshControlTokenFromServer,
  refreshRuntimeApiOrigin,
} from '../api/clients/http-client';

/** Accepted means handed to the local transport; server ACK/terminal events are separate. */
export type SocketSendResult = { status: 'accepted' | 'offline' | 'rejected' };

/** 事件处理器类型 */
export type EventHandler = (data: unknown) => void;
type HeartbeatCorrelation = { timestamp: number; request_id: string; client_id: string };
export type HeartbeatCorrelationAudit = {
  emitted: true;
  echoed: true;
  echo_count: 1;
  correlation: { timestamp: number; request_id: '[verified]'; client_id: '[verified]' };
};
export class SocketConnection {
  protected socket: Socket | null = null;
  private readonly configuredUrl: string;
  private url: string;
  private handlers: Map<string, Set<EventHandler>> = new Map();
  private opening = false;
  private authRetryInFlight = false;
  private authRetryOperation = 0;
  private connectionEpoch = 0;

  /** 响应式连接状态 */
  public connected: Ref<boolean> = ref(false);

  /** 重连尝试次数 */
  public reconnectAttempts: Ref<number> = ref(0);

  constructor(url: string = API_ORIGIN) {
    this.configuredUrl = url;
    this.url = url;
  }

  /** 建立 Socket.IO 连接 */
  connect(): void {
    if (this.socket?.connected || this.opening) return;

    this.opening = true;
    const epoch = ++this.connectionEpoch;
    void this.bootstrapAndOpenSocket(epoch);
  }

  private shouldUseRuntimeApiOrigin(): boolean {
    try {
      const configured = new URL(this.configuredUrl);
      const api = new URL(API_ORIGIN);
      return configured.origin === api.origin;
    } catch {
      return false;
    }
  }

  private async resolveSocketUrl(authToken: string): Promise<string> {
    if (!this.shouldUseRuntimeApiOrigin()) return this.configuredUrl;
    const headers: Record<string, string> = authToken ? { Authorization: `Bearer ${authToken}` } : {};
    return refreshRuntimeApiOrigin(headers);
  }

  private async bootstrapAndOpenSocket(epoch: number): Promise<void> {
    try {
      let authToken = getBackendAuthToken();
      if (!authToken) {
        try {
          authToken = await refreshControlTokenFromServer();
          if (epoch !== this.connectionEpoch) return;
        } catch (error) {
          logger.warn('[SocketIO] Control token bootstrap failed before connect:', error);
        }
      }
      if (epoch !== this.connectionEpoch) return;
      if (!authToken) {
        logger.warn('[SocketIO] Backend auth token missing; skip connection until the Electron control page provides authorization.');
        return;
      }
      this.url = await this.resolveSocketUrl(authToken || '');
      if (epoch !== this.connectionEpoch) return;
      this.openSocket(authToken);
    } finally {
      if (epoch === this.connectionEpoch) this.opening = false;
    }
  }

  private openSocket(authToken: string = getBackendAuthToken()): void {
    if (this.socket?.connected) return;
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
    }
    const socket = io(this.url, {
      path: '/socket.io',
      transports: ['websocket', 'polling'],
      auth: authToken ? { token: authToken } : undefined,
      reconnection: true,
      reconnectionAttempts: 10,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      timeout: 10000,
    });
    this.socket = socket;

    // 连接生命周期
    socket.on(SocketEvents.CONNECT, () => {
      if (this.socket !== socket) return;
      logger.info('[SocketIO] Connected:', socket.id);
      this.connected.value = true;
      this.reconnectAttempts.value = 0;
    });

    socket.on(SocketEvents.DISCONNECT, (reason: string) => {
      if (this.socket !== socket) return;
      logger.info('[SocketIO] Disconnected:', reason);
      this.connected.value = false;
    });

    socket.on('connect_error', (err: Error) => {
      if (this.socket !== socket) return;
      logger.warn('[SocketIO] Connection attempt failed:', err.message);
      this.reconnectAttempts.value++;
      if (err.message.toLowerCase().includes('reject')) {
        this.retryWithFreshAuthToken(socket);
      }
    });

    socket.io.on('reconnect_failed', () => {
      if (this.socket !== socket) return;
      logger.error('[SocketIO] Reconnection failed after all attempts');
    });

    // 注册已有的事件处理器
    for (const [event, handlerSet] of this.handlers.entries()) {
      for (const handler of handlerSet) {
        socket.on(event, handler);
      }
    }

    // 心跳
    this.startHeartbeat();
  }

  private retryWithFreshAuthToken(retrySocket: Socket): void {
    if (this.socket !== retrySocket || this.authRetryInFlight) return;
    const epoch = this.connectionEpoch;
    const operation = ++this.authRetryOperation;
    const isCurrent = () => (
      operation === this.authRetryOperation
      && epoch === this.connectionEpoch
      && this.socket === retrySocket
    );
    this.authRetryInFlight = true;
    void refreshControlTokenFromServer()
      .then(async (token) => {
        if (!token || !isCurrent() || retrySocket.connected) return;
        const url = await this.resolveSocketUrl(token);
        if (!isCurrent() || retrySocket.connected) return;
        this.url = url;
        retrySocket.auth = { token };
        retrySocket.connect();
      })
      .catch((error) => {
        logger.warn('[SocketIO] Control token refresh failed after rejected connection:', error);
      })
      .finally(() => {
        if (operation === this.authRetryOperation) this.authRetryInFlight = false;
      });
  }

  /** 断开连接 */
  disconnect(): void {
    this.connectionEpoch += 1;
    this.authRetryOperation += 1;
    this.opening = false;
    this.authRetryInFlight = false;
    if (this.socket) {
      this.stopHeartbeat();
      this.socket.disconnect();
      this.socket = null;
      this.connected.value = false;
    }
  }

  /** 发送事件 */
  emit(event: string, data?: unknown): SocketSendResult {
    if (!this.socket?.connected) {
      logger.warn('[SocketIO] Not connected, event not sent:', event);
      return { status: 'offline' };
    }
    try {
      this.socket.emit(event, data);
      return { status: 'accepted' };
    } catch (error) {
      logger.warn('[SocketIO] Event rejected:', event, error);
      return { status: 'rejected' };
    }
  }

  /** 注册事件监听 */
  on(event: string, handler: EventHandler): void {
    let handlerSet = this.handlers.get(event);
    if (!handlerSet) {
      handlerSet = new Set();
      this.handlers.set(event, handlerSet);
    }
    handlerSet.add(handler);

    // 如果已连接，立即注册到 socket
    if (this.socket) {
      this.socket.on(event, handler);
    }
  }

  /** 注册一次性事件监听 */
  once(event: string, handler: EventHandler): void {
    if (this.socket) {
      this.socket.once(event, handler);
    }
  }

  /** 移除事件监听 */
  off(event: string, handler?: EventHandler): void {
    if (handler) {
      this.handlers.get(event)?.delete(handler);
      this.socket?.off(event, handler);
    } else {
      this.handlers.delete(event);
      this.socket?.off(event);
    }
  }

  /** 是否已连接 */
  isConnected(): boolean {
    return this.connected.value;
  }

  /** Socket ID */
  get id(): string | undefined {
    return this.socket?.id;
  }

  // ─── 心跳 ──────────────────────────────────

  private heartbeatInterval: ReturnType<typeof setInterval> | null = null;
  private heartbeatPaused = false;

  private emitHeartbeat(): void {
    if (this.socket?.connected) {
      this.emit(SocketEvents.HEARTBEAT, { timestamp: Date.now() });
    }
  }

  pauseHeartbeat(): void {
    this.heartbeatPaused = true;
    this.stopHeartbeat();
  }

  async emitHeartbeatOnceAndWaitForEcho(options: {
    timeoutMs?: number;
    duplicateWindowMs?: number;
    correlation?: HeartbeatCorrelation;
  } = {}): Promise<HeartbeatCorrelationAudit> {
    const clientId = this.socket?.id || '';
    if (!this.socket?.connected || !clientId) throw new Error('Socket did not connect for isolated heartbeat');
    const correlation = options.correlation ?? {
      timestamp: Date.now(),
      request_id: `heartbeat-${crypto.randomUUID()}`,
      client_id: clientId,
    };
    const timeoutMs = options.timeoutMs ?? 2_000;
    const duplicateWindowMs = options.duplicateWindowMs ?? 100;
    let handler: EventHandler | undefined;
    try {
      return await new Promise<HeartbeatCorrelationAudit>((resolve, reject) => {
        let echoCount = 0;
        let settleTimer: ReturnType<typeof setTimeout> | undefined;
        const timeout = setTimeout(() => reject(new Error('Heartbeat echo timed out')), timeoutMs);
        const fail = (message: string) => {
          clearTimeout(timeout);
          if (settleTimer) clearTimeout(settleTimer);
          reject(new Error(message));
        };
        handler = (value) => {
          if (!value || typeof value !== 'object') return fail('Heartbeat echo correlation did not match');
          const payload = value as Record<string, unknown>;
          const keys = Object.keys(payload).sort();
          if (
            keys.join(',') !== 'client_id,request_id,timestamp'
            || payload['timestamp'] !== correlation.timestamp
            || payload['request_id'] !== correlation.request_id
            || payload['client_id'] !== correlation.client_id
          ) {
            return fail('Heartbeat echo correlation did not match');
          }
          echoCount += 1;
          if (echoCount > 1) return fail('Heartbeat echo was duplicated');
          clearTimeout(timeout);
          settleTimer = setTimeout(() => resolve({
            emitted: true,
            echoed: true,
            echo_count: 1,
            correlation: {
              timestamp: correlation.timestamp,
              request_id: '[verified]',
              client_id: '[verified]',
            },
          }), duplicateWindowMs);
        };
        this.on(SocketEvents.HEARTBEAT, handler);
        this.emit(SocketEvents.HEARTBEAT, correlation);
      });
    } finally {
      if (handler) this.off(SocketEvents.HEARTBEAT, handler);
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    if (this.heartbeatPaused) return;
    this.heartbeatInterval = setInterval(() => {
      this.emitHeartbeat();
    }, 30000); // 30秒心跳
  }

  private stopHeartbeat(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
  }
}
