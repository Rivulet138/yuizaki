import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope } from "vue";
import { useToolPanelStream } from "./useToolPanelStream";
import { useToolPanelRequests } from "./useToolPanelRequests";

const { api, notify } = vi.hoisted(() => ({
  api: {
    stream: vi.fn(), twitchConfig: vi.fn(), updateTwitchConfig: vi.fn(), probeTwitch: vi.fn(),
    reconfigureTwitch: vi.fn(), configureTwitchSubscriptions: vi.fn(), connectTwitch: vi.fn(), disconnectTwitch: vi.fn(),
  },
  notify: { warning: vi.fn(), info: vi.fn(), success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/api/client", () => ({ systemClient: api }));
vi.mock("@/api/clients/system-client", () => ({ systemClient: api }));
vi.mock("element-plus", () => ({ ElMessage: notify, ElMessageBox: { confirm: vi.fn() } }));
vi.mock("vue-router", () => ({ useRoute: () => ({ params: { workspaceId: "test" } }) }));
vi.mock("@/app/composables/useUiCapabilities", () => ({
  useUiCapabilities: () => ({ capability: () => ({ available: true }) }),
}));
vi.mock("@/i18n", () => ({
  currentLocale: { value: "en" },
  t: (key: string, params?: Record<string, unknown>) => params ? `${key} ${JSON.stringify(params)}` : key,
}));

let scope: ReturnType<typeof effectScope>;
function setup() {
  scope = effectScope();
  const requests = useToolPanelRequests();
  const panel = scope.run(() => useToolPanelStream(requests))!;
  return { panel, requests };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("window", { sessionStorage: { getItem: vi.fn(() => null) } });
  api.stream.mockResolvedValue({ state: "disconnected" });
  api.twitchConfig.mockResolvedValue({ secureStorageAvailable: true, configured: {}, subscriptionProvider: "none" });
  api.updateTwitchConfig.mockResolvedValue({ ok: true });
  api.probeTwitch.mockResolvedValue({ ok: true, configured: {} });
});
afterEach(() => { scope?.stop(); vi.unstubAllGlobals(); });

const operations = [
  ["reconfigureTwitch", "reconfiguringTwitch", "reconfigureTwitch", "tools.stream.twitchReconfigured", "tools.stream.twitchReconfigureError"],
  ["saveTwitchSubscriptions", "loadingTwitchSubscriptions", "configureTwitchSubscriptions", "tools.stream.subscriptionSavedMessage", "tools.stream.subscriptionSaveError"],
  ["connectTwitch", "connectingTwitch", "connectTwitch", "tools.stream.ircConnectRequested", "tools.stream.ircConnectError"],
  ["disconnectTwitch", "disconnectingTwitch", "disconnectTwitch", "tools.stream.ircDisconnectedMessage", "tools.stream.ircDisconnectError"],
] as const;

describe("tool panel Twitch operations", () => {
  it.each(operations)("%s preserves loading, duplicate suppression and refresh", async (method, flag, endpoint, success) => {
    let resolve!: (value: { ok: boolean }) => void;
    api[endpoint].mockImplementation(() => new Promise(done => { resolve = done; }));
    const { panel } = setup();
    panel.twitchSubscriptionDraft.value = ["channel.follow"];
    const pending = panel[method]();
    expect(panel[flag].value).toBe(true);
    await panel[method]();
    expect(api[endpoint]).toHaveBeenCalledTimes(1);
    expect(api.stream).not.toHaveBeenCalled();
    if (method === "saveTwitchSubscriptions") expect(api[endpoint]).toHaveBeenCalledWith(["channel.follow"]);
    resolve({ ok: true });
    await pending;
    expect(api.stream).toHaveBeenCalledTimes(1);
    expect(notify.success).toHaveBeenCalledWith(success);
    expect(panel[flag].value).toBe(false);
  });
  it.each(operations)("%s reports errors and releases loading", async (method, flag, endpoint, _success, errorKey) => {
    api[endpoint].mockRejectedValue(new Error("offline"));
    const { panel } = setup();
    await panel[method]();
    expect(panel[flag].value).toBe(false);
    expect(notify.error).toHaveBeenCalledWith(expect.stringContaining(errorKey));
    expect(notify.success).not.toHaveBeenCalled();
    expect(api.stream).not.toHaveBeenCalled();
  });
  it.each([
    ["reconfigureTwitch", "reconfigureTwitch", "tools.stream.twitchReconfigureNotApplied"],
    ["saveTwitchSubscriptions", "configureTwitchSubscriptions", "tools.stream.subscriptionNotSaved"],
  ] as const)("%s warns without refreshing rejected changes", async (method, endpoint, fallback) => {
    const { panel } = setup();
    api[endpoint].mockResolvedValue({ ok: false, error: "rejected" });
    await panel[method]();
    expect(notify.warning).toHaveBeenLastCalledWith("rejected");
    api[endpoint].mockResolvedValue({ ok: false });
    await panel[method]();
    expect(notify.warning).toHaveBeenLastCalledWith(fallback);
    expect(api.stream).not.toHaveBeenCalled();
  });
  it("refreshes the stream after an unsuccessful IRC connection request", async () => {
    api.connectTwitch.mockResolvedValue({ ok: false });
    const { panel } = setup();
    await panel.connectTwitch();
    expect(api.stream).toHaveBeenCalledTimes(1);
    expect(notify.warning).toHaveBeenCalledWith("tools.stream.ircNotConnected");
  });
  it("initializes subscription drafts once while keeping live status reactive", async () => {
    const { panel } = setup();
    api.stream.mockResolvedValue({ platforms: { twitch: {
      subscriptionPlan: { desired: ["channel.follow"] }, ircConnection: { status: "backoff", nextRetryInSeconds: 1.2 },
    } } });
    await panel.loadStream();
    expect(panel.twitchSubscriptionDraft.value).toEqual(["channel.follow"]);
    expect(panel.twitchIrcStatusLabel.value).toContain('"seconds":2');
    panel.twitchSubscriptionDraft.value = ["channel.subscribe"];
    api.stream.mockResolvedValue({ platforms: { twitch: {
      subscriptionPlan: { desired: ["channel.chat.message"] }, ircConnection: { status: "connected" },
    } } });
    await panel.loadStream();
    expect(panel.twitchSubscriptionDraft.value).toEqual(["channel.subscribe"]);
    expect(panel.twitchIrcStatusLabel.value).toBe("tools.stream.ircConnected");
  });
  it.each([
    [undefined, "tools.state.disabled"],
    [{ status: "connected" }, "tools.stream.ircConnected"],
    [{ status: "connecting" }, "tools.stream.ircConnecting"],
    [{ status: "backoff" }, "tools.stream.ircWaitingReconnect"],
    [{ status: "unconfigured" }, "tools.state.notConfigured"],
    [{ status: "revoked" }, "tools.stream.ircRevoked"],
    [{ status: "disconnected" }, "tools.stream.ircDisconnected"],
  ])("projects IRC state %j", async (ircConnection, expected) => {
    const { panel } = setup();
    api.stream.mockResolvedValue({ platforms: { twitch: { ircConnection } } });
    await panel.loadStream();
    expect(panel.twitchIrcStatusLabel.value).toBe(expected);
  });
  it("keeps credential drafts and existing configuration actions connected", async () => {
    const { panel } = setup();
    panel.twitchClientIdDraft.value = "client-id";
    panel.twitchChatTokenDraft.value = "secret";
    panel.twitchSubscriptionProviderDraft.value = "helix";
    await panel.saveTwitchConfig();
    expect(api.updateTwitchConfig).toHaveBeenCalledWith(expect.objectContaining({
      clientId: "client-id", chatToken: "secret", subscriptionProvider: "helix",
    }));
    expect(panel.twitchClientIdDraft.value).toBe("");
    expect(panel.twitchChatTokenDraft.value).toBe("");
    expect(panel.savingTwitchConfig.value).toBe(false);
    expect(panel.probingTwitchConfig.value).toBe(false);
    expect(panel.actionResult.value).toBe("tools.recovery.twitchSaved");
    expect(panel.twitchConfigStatusText.value).toBe("tools.stream.twitchStatusUnconfigured");
    expect(api.probeTwitch).toHaveBeenCalledTimes(1);
    expect(panel.twitchSubscriptionOptions.value.map(option => option.value)).toEqual([
      "channel.chat.message", "channel.follow", "channel.subscribe",
    ]);
    await panel.clearTwitchConfig();
    expect(api.updateTwitchConfig).toHaveBeenLastCalledWith(expect.objectContaining({ clearClientId: true, clearChatToken: true }));
    expect(notify.success).toHaveBeenCalledWith("tools.stream.twitchCleared");
  });
});
