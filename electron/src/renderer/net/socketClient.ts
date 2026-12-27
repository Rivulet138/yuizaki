/**
 * Socket.IO 客户端
 * 与 Python 后端 Socket.IO 服务器通信
 * 逐步替代 wsClient.ts（现阶段并行运行）
 */
import type { ChatOptions } from '../../shared/types';
import { SocketEvents } from '../../shared/runtimeProtocol';
import { SocketConnection, type EventHandler, type SocketSendResult } from './socketConnection';

export { SocketEvents } from '../../shared/runtimeProtocol';
export type { SocketEventName } from '../../shared/runtimeProtocol';
export type { HeartbeatCorrelationAudit, SocketSendResult } from './socketConnection';

type ScreenshotMode = 'observe' | 'frame' | 'vision' | 'ocr' | 'discard';
type ScreenshotOptions = {
  displayIndex?: number;
  mode?: ScreenshotMode;
  region?: { x: number; y: number; width: number; height: number };
  caption?: string;
  source?: 'desktop' | 'window' | 'region' | 'pet';
  timestamp?: number;
  frameId?: string;
  changeScore?: number;
  captureReason?: 'initial' | 'change' | 'voice_change' | 'heartbeat' | 'manual' | 'agent_turn';
  workspaceId?: string;
  sessionId?: string;
  turnId?: string;
  jobId?: string;
  requestId?: string;
  generationId?: string;
  interruptionEpoch?: number;
};
export type ToolCallOptions = {
  requestId?: string;
  runId?: string;
  jobId?: string;
  source?: string;
  retry?: boolean;
  version?: number;
};
export type ToolRecheckOptions = Pick<ToolCallOptions, 'requestId' | 'runId' | 'jobId' | 'source'>;
export type ToolRecheckResult = {
  id: string;
  status: 'verified' | 'unverified' | 'error' | 'unavailable';
  reason?: string;
  evidence?: string[];
  durationMs?: number;
};

export class SocketClient extends SocketConnection {
  // ─── 便捷方法 ──────────────────────────────

  /** 发送 LLM 请求 */
  sendLLMRequest(messages: Array<{ role: string; content: string }>, sessionId?: string, requestId?: string, workspaceId?: string, chatOptions?: ChatOptions, generationId?: string, turnId?: string, interruptionEpoch?: number): SocketSendResult {
    return this.emit(SocketEvents.LLM_REQUEST, {
      messages,
      session_id: sessionId || '',
      request_id: requestId || '',
      generation_id: generationId || '',
      turn_id: turnId || '',
      interruption_epoch: interruptionEpoch ?? 0,
      version: 1,
      workspace_id: workspaceId || '',
      chat_options: chatOptions,
    });
  }

  /** 发送 Agent 对话请求（规则驱动，内部可调用 RAG/工具） */
  sendAgentChat(messages: Array<{ role: string; content: string }>, sessionId?: string, petControlContext?: unknown, requestId?: string, workspaceId?: string, chatOptions?: ChatOptions, interruptionEpoch?: number, generationId?: string, turnId?: string, runtimeIdentity?: { conversationId?: string; operationId?: string; stepIndex?: number; runId?: string }): SocketSendResult {
    return this.emit(SocketEvents.AGENT_CHAT, {
      messages,
      session_id: sessionId || '',
      workspace_id: workspaceId || '',
      pet_control_context: petControlContext,
      request_id: requestId || '',
      generation_id: generationId || '',
      turn_id: turnId || '',
      ...(runtimeIdentity?.conversationId ? { conversation_id: runtimeIdentity.conversationId } : {}),
      ...(runtimeIdentity?.operationId ? { operation_id: runtimeIdentity.operationId } : {}),
      ...(runtimeIdentity?.stepIndex !== undefined ? { step_index: runtimeIdentity.stepIndex } : {}),
      ...(runtimeIdentity?.runId ? { run_id: runtimeIdentity.runId } : {}),
      version: 1,
      chat_options: chatOptions,
      interruption_epoch: interruptionEpoch ?? 0,
    });
  }

  /** 发送音频块 */
  sendAudioChunk(chunk: string, sampleRate: number = 16000, isFinal: boolean = false, envelope?: { sessionId: string; generationId: string; turnId: string; requestId: string; interruptionEpoch: number; version: 1 }): SocketSendResult {
    return this.emit(SocketEvents.AUDIO_CHUNK, {
      chunk,
      sample_rate: sampleRate,
      is_final: isFinal,
      session_id: envelope?.sessionId || '',
      generation_id: envelope?.generationId || '',
      turn_id: envelope?.turnId || '',
      request_id: envelope?.requestId || '',
      interruption_epoch: envelope?.interruptionEpoch ?? 0,
      version: envelope?.version ?? 1,
    });
  }

  requestScreenshot(image: string, options: ScreenshotOptions = {}): SocketSendResult {
    const payload: Record<string, unknown> = {
      image,
      display_index: options.displayIndex ?? 0,
      mode: options.mode ?? 'observe',
    };
    if (options.region) payload.region = options.region;
    if (options.caption) payload.caption = options.caption;
    if (options.source) payload.source = options.source;
    if (options.timestamp !== undefined) payload.timestamp = options.timestamp;
    if (options.frameId) payload.frame_id = options.frameId;
    if (options.changeScore !== undefined) payload.change_score = options.changeScore;
    if (options.captureReason) payload.capture_reason = options.captureReason;
    if (options.workspaceId) payload.workspace_id = options.workspaceId;
    if (options.sessionId) payload.session_id = options.sessionId;
    if (options.turnId) payload.turn_id = options.turnId;
    if (options.jobId) payload.job_id = options.jobId;
    if (options.requestId) payload.request_id = options.requestId;
    if (options.generationId) payload.generation_id = options.generationId;
    if (options.interruptionEpoch !== undefined) payload.interruption_epoch = options.interruptionEpoch;
    return this.emit(SocketEvents.SCREENSHOT_REQUEST, payload);
  }

  clearVisualContext(): SocketSendResult {
    return this.emit(SocketEvents.SCREENSHOT_REQUEST, { mode: 'clear' });
  }

  discardScreenshotRequest(request: Record<string, unknown>, reason: string): SocketSendResult {
    return this.emit(SocketEvents.SCREENSHOT_REQUEST, {
      mode: 'discard',
      workspace_id: request['workspaceId'],
      session_id: request['sessionId'],
      turn_id: request['turnId'],
      job_id: request['jobId'],
      request_id: request['requestId'],
      frame_id: request['frameId'],
      interruption_epoch: request['interruptionEpoch'],
      reason,
    });
  }

  /** 发送工具调用 */
  sendToolCall(id: string, name: string, args: Record<string, unknown>, options: ToolCallOptions = {}): SocketSendResult {
    const payload: Record<string, unknown> = { id, name, args, version: options.version ?? 1 };
    if (options.requestId) payload.request_id = options.requestId;
    if (options.runId) payload.run_id = options.runId;
    if (options.jobId) payload.job_id = options.jobId;
    if (options.source) payload.source = options.source;
    if (options.retry !== undefined) payload.retry = options.retry;
    return this.emit(SocketEvents.TOOL_CALL, payload);
  }

  /** Probe a tool's current effect without repeating the original action. */
  sendToolRecheck(id: string, name: string, args: Record<string, unknown>, options: ToolRecheckOptions = {}): SocketSendResult {
    const payload: Record<string, unknown> = { id, name, args, version: 1 };
    if (options.requestId) payload.request_id = options.requestId;
    if (options.runId) payload.run_id = options.runId;
    if (options.jobId) payload.job_id = options.jobId;
    if (options.source) payload.source = options.source;
    return this.emit(SocketEvents.TOOL_RECHECK, payload);
  }

  requestToolRecheck(
    id: string,
    name: string,
    args: Record<string, unknown>,
    options: ToolRecheckOptions & { timeoutMs?: number } = {},
  ): Promise<ToolRecheckResult> {
    const timeoutMs = Math.max(250, Math.min(30_000, options.timeoutMs ?? 5_000));
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.off(SocketEvents.TOOL_RECHECK_RESULT, handler);
        reject(new Error('Tool status check timed out'));
      }, timeoutMs);
      const handler: EventHandler = (value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return;
        const result = value as Record<string, unknown>;
        if (result.id !== id) return;
        window.clearTimeout(timer);
        this.off(SocketEvents.TOOL_RECHECK_RESULT, handler);
        const status = typeof result.status === 'string' ? result.status : 'error';
        if (!['verified', 'unverified', 'error', 'unavailable'].includes(status)) {
          reject(new Error('Invalid tool status check response'));
          return;
        }
        resolve({
          id,
          status: status as ToolRecheckResult['status'],
          ...(typeof result.reason === 'string' ? { reason: result.reason } : {}),
          ...(Array.isArray(result.evidence) ? { evidence: result.evidence.filter((item): item is string => typeof item === 'string').slice(0, 6) } : {}),
          ...(typeof result.durationMs === 'number' && Number.isFinite(result.durationMs) ? { durationMs: result.durationMs } : {}),
        });
      };
      this.on(SocketEvents.TOOL_RECHECK_RESULT, handler);
      const result = this.sendToolRecheck(id, name, args, options);
      if (result.status !== 'accepted') {
        window.clearTimeout(timer);
        this.off(SocketEvents.TOOL_RECHECK_RESULT, handler);
        reject(new Error(`Tool status check ${result.status}`));
      }
    });
  }

  /** 发送 RAG 查询 */
  sendRAGQuery(query: string, options?: { topK?: number; sessionId?: string; workspaceId?: string; scope?: string; layers?: string[] }): SocketSendResult {
    return this.emit(SocketEvents.RAG_QUERY, {
      query,
      top_k: options?.topK ?? 5,
      session_id: options?.sessionId,
      workspace_id: options?.workspaceId,
      scope: options?.scope,
      layers: options?.layers,
    });
  }

  sendInterrupt(sessionId?: string, requestId?: string, source: 'manual' | 'voice' = 'manual'): SocketSendResult {
    return this.emit(SocketEvents.INTERRUPT, {
      session_id: sessionId || '',
      request_id: requestId || '',
      source,
    });
  }

  sendClientTiming(stage:
    | 'renderer_dom_content_loaded'
    | 'renderer_first_contentful_paint'
    | 'renderer_lcp'
    | 'socket_connected'
    | 'playback_start'
    | 'interrupt_ack'
    | 'realtime_connect'
    | 'realtime_transcript_stable'
    | 'realtime_speech_to_response'
    | 'realtime_speech_to_playback'
    | 'realtime_turn_complete'
    | 'realtime_interrupt_ack'
    | 'realtime_playback_stop'
    | 'realtime_playback_recovery'
    | 'realtime_provider_cancel',
  options: {
    sessionId?: string;
    generationId?: string;
    elapsedMs?: number;
    ok?: boolean;
    recovered?: boolean;
    recoveryLatencyMs?: number;
    playbackUnderruns?: number;
  } = {}): void {
    this.emit(SocketEvents.CLIENT_TIMING, {
      stage,
      session_id: options.sessionId || '',
      generation_id: options.generationId || '',
      ...(Number.isFinite(options.elapsedMs) ? { elapsed_ms: options.elapsedMs } : {}),
      ...(typeof options.ok === 'boolean' ? { ok: options.ok } : {}),
      ...(typeof options.recovered === 'boolean' ? { recovered: options.recovered } : {}),
      ...(Number.isFinite(options.recoveryLatencyMs) ? { recovery_latency_ms: options.recoveryLatencyMs } : {}),
      ...(Number.isFinite(options.playbackUnderruns) ? { playback_underruns: options.playbackUnderruns } : {}),
    });
  }

  sendPermissionResponse(requestId: string, allowed: boolean, remember: boolean = false): Promise<void> {
    const socket = this.socket;
    if (!socket?.connected) {
      return Promise.reject(new Error('Socket is not connected'));
    }

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const timeout = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error('Permission response acknowledgement timed out'));
      }, 10000);

      socket.emit(
        SocketEvents.PERMISSION_RESPONSE,
        {
          request_id: requestId,
          allowed,
          remember,
        },
        (ack: unknown) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeout);
          if (typeof ack === 'object' && ack !== null && 'ok' in ack && ack.ok === true) {
            resolve();
            return;
          }
          const payload = typeof ack === 'object' && ack !== null ? ack as Record<string, unknown> : {};
          const error = new Error(
            typeof payload.message === 'string'
              ? payload.message
              : 'Permission response was rejected by the server',
          ) as Error & { code?: string };
          if (typeof payload.code === 'string') error.code = payload.code;
          reject(error);
        },
      );
    });
  }

  sendSVCConvert(audio: string, speakerId: number = 0, transpose: number = 0): SocketSendResult {
    return this.emit(SocketEvents.SVC_CONVERT, {
      audio,
      speaker_id: speakerId,
      transpose,
    });
  }
}

/** 全局单例 */
let _instance: SocketClient | null = null;

export function getSocketClient(url?: string): SocketClient {
  if (!_instance) {
    _instance = new SocketClient(url);
  }
  return _instance;
}
