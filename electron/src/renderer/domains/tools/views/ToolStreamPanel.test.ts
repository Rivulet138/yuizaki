import { createSSRApp, defineComponent, h, reactive } from "vue";
import { renderToString } from "@vue/server-renderer";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compileStyle, parse } from "@vue/compiler-sfc";
import { afterEach, describe, expect, it, vi } from "vitest";

const controls = vi.hoisted(
  () =>
    [] as Array<{
      kind: string;
      attrs: Record<string, any>;
      children: unknown[];
    }>,
);
vi.mock("@/i18n", () => ({
  t: (key: string, values?: unknown) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}));
vi.mock("@element-plus/icons-vue", () => ({ Refresh: "refresh-icon" }));
vi.mock("element-plus", async () => {
  const { defineComponent, h } = await import("vue");
  return Object.fromEntries(
    [
      "Alert",
      "Empty",
      "Button",
      "Checkbox",
      "CheckboxGroup",
      "Switch",
      "Input",
      "Option",
      "Select",
      "InputNumber",
      "Tag",
    ].map((name) => [
      `El${name}`,
      defineComponent({
        inheritAttrs: false,
        setup(_, { attrs, slots }) {
          return () => {
            const children = slots.default?.() ?? [];
            controls.push({ kind: name, attrs, children });
            return h(`test-${name.toLowerCase()}`, attrs, children);
          };
        },
      }),
    ]),
  );
});
vi.mock("element-plus/es/components/alert/style/css", () => ({}));
vi.mock("element-plus/es/components/empty/style/css", () => ({}));
vi.mock("element-plus/es/components/button/style/css", () => ({}));
vi.mock("element-plus/es/components/checkbox/style/css", () => ({}));
vi.mock("element-plus/es/components/checkbox-group/style/css", () => ({}));
vi.mock("element-plus/es/components/switch/style/css", () => ({}));
vi.mock("element-plus/es/components/input/style/css", () => ({}));
vi.mock("element-plus/es/components/option/style/css", () => ({}));
vi.mock("element-plus/es/components/select/style/css", () => ({}));
vi.mock("element-plus/es/components/input-number/style/css", () => ({}));
vi.mock("element-plus/es/components/tag/style/css", () => ({}));
import ToolStreamPanel from "./ToolStreamPanel.vue";
import ToolStreamRecovery from "./ToolStreamRecovery.vue";

afterEach(() => {
  controls.length = 0;
});
function makePanel(overrides: Record<string, unknown> = {}) {
  const panel: Record<string, any> = {
    hostHttpAvailable: true,
    streamStatusLabel: "ready",
    streamStatusTag: "success",
    twitchConfigStatusText: "configured",
    twitchIrcStatusLabel: "connected",
    obsProfiles: [{ profileName: "Gaming" }],
    obsCurrentProfile: "Gaming",
    obsProfileDraft: "Studio",
    twitchSubscriptionDraft: ["chat"],
    twitchSubscriptionOptions: [{ value: "chat", label: "Chat" }],
    streamCapabilities: [
      {
        id: "stream.scene",
        name: "Switch scene",
        available: true,
        executionReady: true,
        riskLevel: "high",
      },
    ],
    streamSnapshot: {
      adapter: { id: "obs", configured: true, passwordConfigured: true },
      platforms: {
        twitch: {
          eventsubConfigured: true,
          outboundActions: true,
          ircConnection: { desired: false },
        },
      },
      preview: {
        action: "stream.scene",
        requestId: "request-1",
        riskLevel: "high",
      },
    },
    streamActions: [
      {
        requestId: "request-1",
        at: "now",
        status: "pending",
        action: "stream.scene",
        errorCode: "waiting",
      },
    ],
    streamEvents: [
      { eventId: "event-1", kind: "chat", text: "Hello", author: "Viewer" },
    ],
    streamDrafts: [
      {
        draftId: "draft-1",
        eventId: "event-1",
        status: "generated",
        reply: "Welcome",
        createdAt: "now",
      },
    ],
    streamDraftByEventId: new Map([["event-1", { status: "generated" }]]),
    streamDraftConsumer: { enabled: true, running: true },
    streamActionsLoaded: true,
    streamPendingExecution: true,
    streamPreviewExecutionReady: true,
    streamExecution: null,
    previewingStreamCapability: "",
    generatingStreamDraft: "",
    uncertainStreamRequest: "",
  };
  for (const name of [
    "probeStream",
    "loadStream",
    "connectTwitch",
    "disconnectTwitch",
    "reconfigureTwitch",
    "saveTwitchConfig",
    "probeTwitchConfig",
    "clearTwitchConfig",
    "configureObs",
    "clearObsPassword",
    "loadObsProfiles",
    "previewObsProfileSwitch",
    "saveTwitchSubscriptions",
    "toggleStreamTakeover",
    "saveStreamModeration",
    "toggleStreamDraftConsumer",
    "previewStream",
    "confirmStreamExecution",
    "reconcileStreamExecution",
    "loadStreamActions",
    "consumeStreamDrafts",
    "loadStreamEvents",
    "generateStreamDraft",
    "loadStreamDrafts",
    "previewDraftSend",
    "retryStreamDraft",
  ])
    panel[name] = vi.fn();
  for (const name of [
    "streamRiskLabel",
    "streamActionLabel",
    "formatStreamActionStatus",
    "formatStreamEventTime",
    "streamEventKindLabel",
    "streamDraftDeliveryLabel",
  ])
    panel[name] = (value: unknown) => String(value);
  panel.streamEventId = (event: { eventId?: string }) => event.eventId ?? "";
  return reactive(Object.assign(panel, overrides));
}
async function render(panel: ReturnType<typeof makePanel>, auditError?: string) {
  controls.length = 0;
  return renderToString(
    createSSRApp(
      defineComponent({
        render: () => [
          h(ToolStreamRecovery, { panel: panel as never, auditError, onRetryAudit: panel.loadStreamActions }),
          h(ToolStreamPanel, { panel: panel as never }),
        ],
      }),
    ),
  );
}
function textOf(nodes: unknown[]): string {
  return nodes
    .map((node) => {
      if (typeof node === "string" || typeof node === "number")
        return String(node);
      if (node && typeof node === "object" && "children" in node)
        return textOf(
          Array.isArray(node.children) ? node.children : [node.children],
        );
      return "";
    })
    .join("");
}
function button(label: string) {
  const found = controls.find(
    (control) =>
      control.kind === "Button" && textOf(control.children).trim() === label,
  );
  expect(found, label).toBeDefined();
  return found!.attrs;
}

describe("ToolStreamPanel behavior", () => {
  it("renders the configured connection, safety, preview, audit, event and draft sections", async () => {
    const html = await render(makePanel());
    for (const text of [
      "tools.stream.sectionAria",
      "tools.stream.title",
      "tools.stream.twitchCredentials",
      "OBS WebSocket",
      "tools.stream.obsProfileTitle",
      "tools.stream.subscriptionTitle",
      "tools.stream.moderationTitle",
      "Switch scene",
      "tools.stream.previewLine",
      "tools.stream.auditTitle",
      "stream.scene",
      "tools.stream.eventsTitle",
      "Hello",
      "tools.stream.draftsTitle",
      "Welcome",
    ])
      expect(html).toContain(text);
    expect(html.indexOf("tools.stream.twitchCredentials")).toBeLessThan(
      html.indexOf("OBS WebSocket"),
    );
    expect(html.indexOf("OBS WebSocket")).toBeLessThan(
      html.indexOf("tools.stream.obsProfileTitle"),
    );
    expect(html.indexOf("tools.stream.auditTitle")).toBeLessThan(
      html.indexOf("tools.stream.eventsTitle"),
    );
    expect(html.indexOf("tools.stream.eventsTitle")).toBeLessThan(
      html.indexOf("tools.stream.draftsTitle"),
    );
  });

  it("preserves scoped root behavior, empty states, warnings and disconnected fallbacks", async () => {
    const html = await render(
      makePanel({
        hostHttpAvailable: false,
        streamLoadError: "offline",
        streamSnapshot: { adapter: {}, platforms: {} },
        obsProfiles: [],
        streamCapabilities: [],
        streamActions: [],
        streamEvents: [],
        streamDrafts: [],
      }),
    );
    expect(html).toContain(" inert");
    for (const text of [
      "offline",
      "tools.state.notConnected",
      "tools.state.notConfigured",
      "tools.state.notLoaded",
      "tools.stream.emptyCapabilities",
      "tools.stream.emptyAudit",
      "tools.stream.emptyEvents",
      "tools.stream.emptyDrafts",
    ])
      expect(html).toContain(text);
    expect(
      controls.some(
        (control) =>
          textOf(control.children).trim() === "tools.stream.obsClearPassword",
      ),
    ).toBe(false);
  });

  it("writes model updates to the supplied panel and forwards action arguments", async () => {
    const panel = makePanel();
    await render(panel);
    const models = controls.filter(
      (control) => control.attrs["onUpdate:modelValue"],
    );
    expect(models).toHaveLength(20);
    models.forEach((control, index) =>
      control.attrs["onUpdate:modelValue"](`draft-${index}`),
    );
    expect(
      Object.values(panel).filter(
        (value) => typeof value === "string" && value.startsWith("draft-"),
      ),
    ).toHaveLength(20);
    button("tools.stream.preview").onClick();
    button("tools.stream.generateDraft").onClick();
    button("tools.stream.previewSend").onClick();
    expect(panel.previewStream).toHaveBeenCalledWith("stream.scene");
    expect(panel.generateStreamDraft).toHaveBeenCalledWith(
      panel.streamEvents[0],
    );
    expect(panel.previewDraftSend).toHaveBeenCalledWith(panel.streamDrafts[0]);
    for (const [label, method] of Object.entries({
      probeAdapter: "probeStream",
      saveTwitch: "saveTwitchConfig",
      readOnlyCheck: "probeTwitchConfig",
      clearCredentials: "clearTwitchConfig",
      obsSaveAndProbe: "configureObs",
      obsClearPassword: "clearObsPassword",
      obsReadProfiles: "loadObsProfiles",
      obsPreviewSwitch: "previewObsProfileSwitch",
      savePlan: "saveTwitchSubscriptions",
      saveModeration: "saveStreamModeration",
      confirmExecute: "confirmStreamExecution",
      refreshAudit: "loadStreamActions",
      generatePendingDrafts: "consumeStreamDrafts",
      refreshEvents: "loadStreamEvents",
      refreshDrafts: "loadStreamDrafts",
      connectIrc: "connectTwitch",
    })) {
      button(`tools.stream.${label}`).onClick();
      expect(panel[method]).toHaveBeenCalledOnce();
    }
  });

  it.each([
    { streamActionsLoaded: false },
    { loadingStreamExecute: true },
    { uncertainStreamRequest: "request-1" },
    { streamPendingExecution: false },
    { streamExecution: { ok: true } },
    { streamPreviewExecutionReady: false },
    { streamSnapshot: { preview: { summary: "Preview" } } },
  ])(
    "keeps confirmation disabled when its safety predicate fails (%j)",
    async (overrides) => {
      await render(makePanel(overrides));
      const confirmation = controls.find(
        (control) =>
          control.kind === "Button" &&
          [
            "tools.stream.confirmExecute",
            "tools.stream.capabilityNeedsObs",
          ].includes(textOf(control.children).trim()),
      );
      expect(confirmation?.attrs.disabled).toBe(true);
    },
  );

  it("preserves recovery, revoked connection and failed draft actions", async () => {
    const panel = makePanel({
      uncertainStreamRequest: "request-1",
      streamExecution: { ok: false, outcome: "unknown_effect" },
      streamSnapshot: {
        platforms: {
          twitch: { revoked: true, ircConnection: { desired: true } },
        },
      },
      streamDrafts: [
        {
          draftId: "failed",
          eventId: "event-1",
          status: "failed",
          error: "generation failed",
        },
      ],
    });
    const html = await render(panel, "audit unavailable");
    expect(html).toContain("tools.recovery.unknown");
    expect(html).toContain("audit unavailable");
    expect(html).not.toContain("tools.recovery.queryOriginal");
    expect(html).toContain("generation failed");
    for (const [label, method] of [
      ["tools.recovery.queryAuthority", "reconcileStreamExecution"],
      ["tools.recovery.retryAudit", "loadStreamActions"],
      ["tools.stream.disconnectIrc", "disconnectTwitch"],
      ["tools.stream.markReconfigured", "reconfigureTwitch"],
      ["tools.stream.regenerate", "retryStreamDraft"],
    ] as const) {
      button(label).onClick();
      expect(panel[method]).toHaveBeenCalledOnce();
    }
    expect(panel.retryStreamDraft).toHaveBeenCalledWith(panel.streamDrafts[0]);
  });

  it.each(["known_success", "unknown_effect"])(
    "hides draft sending after %s",
    async (sendStatus) => {
      await render(
        makePanel({
          streamDrafts: [
            { draftId: "sent", status: "generated", reply: "sent", sendStatus },
          ],
        }),
      );
      expect(
        controls.some(
          (control) =>
            textOf(control.children).trim() === "tools.stream.previewSend",
        ),
      ).toBe(false);
    },
  );
});

function scopedRules(files: string[]) {
  return files.flatMap((file) => {
    const filename = fileURLToPath(new URL(file, import.meta.url));
    const { descriptor } = parse(readFileSync(filename, "utf8"));
    return descriptor.styles.flatMap((style) => {
      expect(style.scoped).toBe(true);
      const compiled = compileStyle({
        source: style.content,
        filename,
        id: "data-v-test",
        scoped: true,
      });
      expect(compiled.errors).toEqual([]);
      const rules: string[] = [];
      compiled.rawResult!.root!.walkRules((rule) => {
        const media =
          rule.parent?.type === "atrule"
            ? rule.parent.toString().split("{")[0]!.trim()
            : "";
        for (const selector of rule.selector.split(","))
          rules.push(
            `${media}|${selector.replace(/\[data-v-test\]/g, "").trim()}|${rule.nodes
              .map((node) => node.toString())
              .join(";")
              .replace(/\s+/g, " ")}`,
          );
      });
      return rules;
    });
  });
}
it("retains scoped CSS selectors, declarations, and media rules after extraction", () => {
  expect(
    scopedRules([
      "./ToolStreamPanel.vue",
      "./ToolStreamConnectionControls.vue",
      "./ToolStreamConnectionStatus.vue",
      "./ToolStreamTwitchCredentials.vue",
      "./ToolStreamObsConnectionControls.vue",
      "./ToolStreamSafetyControls.vue",
      "./ToolStreamOperationPanel.vue",
      "./ToolStreamEventDrafts.vue",
    ]).sort(),
  ).toMatchSnapshot();
});
