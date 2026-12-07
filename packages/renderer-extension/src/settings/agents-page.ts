import { rendererAgentLabel } from "../renderer-agent-icon.js";
import { createRendererAgentIcon } from "../renderer-agent-icon.js";
import {
  getSharedAgentVisibilityStore,
  type AgentVisibilityStore,
} from "../agent-visibility-store.js";
import type { RendererSettingsPageDefinition, RendererSettingsPageMountContext } from "./core.js";
import { createRendererSettingsIcon } from "./icons.js";
import type { RendererSettingsMessages } from "./localization.js";

/** One External agent the page can toggle, discovered from installed Harness plugins. */
export interface AgentVisibilityEntry {
  readonly agent: string;
  readonly label: string;
  readonly description: string;
}

export interface AgentVisibilityPageOptions {
  /** Agent ids to offer. Defaults to the ids the settings shell already knows about. */
  agents?: readonly AgentVisibilityEntry[];
}

function createAgentRow(
  entry: AgentVisibilityEntry,
  messages: RendererSettingsMessages,
  store: AgentVisibilityStore,
  document: Document,
): HTMLElement {
  const row = document.createElement("div");
  row.className = "settings-preference-row";
  row.style.minHeight = "72px";
  row.style.gap = "16px";

  const iconContainer = document.createElement("div");
  iconContainer.style.flex = "none";
  iconContainer.style.display = "flex";
  iconContainer.style.alignItems = "center";
  iconContainer.style.justifyContent = "center";
  iconContainer.style.width = "36px";
  iconContainer.style.height = "36px";
  iconContainer.append(createRendererAgentIcon(entry.agent, 28, document));

  const copy = document.createElement("div");
  copy.className = "settings-preference-row__copy";
  const name = document.createElement("strong");
  name.textContent = entry.label;
  const description = document.createElement("span");
  description.textContent = entry.description;
  copy.append(name, description);

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "settings-preference-switch";
  toggle.setAttribute("role", "switch");
  const thumb = document.createElement("span");
  thumb.className = "settings-preference-switch__thumb";
  toggle.append(thumb);

  const statusLabel = document.createElement("span");
  statusLabel.style.fontSize = "12px";
  statusLabel.style.minWidth = "42px";
  statusLabel.style.textAlign = "center";

  const applyState = (visible: boolean): void => {
    toggle.setAttribute("aria-checked", String(visible));
    toggle.setAttribute(
      "aria-label",
      `${entry.label}: ${visible ? messages.enabled : messages.disabled}`,
    );
    statusLabel.textContent = visible ? messages.enabled : messages.disabled;
    statusLabel.style.color = visible ? "#4ade80" : "var(--settings-muted)";
    row.style.opacity = visible ? "1" : "0.55";
  };

  applyState(store.isVisible(entry.agent));

  toggle.addEventListener("click", () => {
    const next = !store.isVisible(entry.agent);
    store.setVisible(entry.agent, next);
    applyState(next);
  });

  const controls = document.createElement("div");
  controls.style.display = "flex";
  controls.style.alignItems = "center";
  controls.style.gap = "10px";
  controls.style.flex = "none";
  controls.append(statusLabel, toggle);

  row.append(iconContainer, copy, controls);
  return row;
}

export function createAgentsSettingsPage(
  messages: RendererSettingsMessages,
  getStore: () => AgentVisibilityStore | null = () => getSharedAgentVisibilityStore(),
  options: AgentVisibilityPageOptions = {},
): RendererSettingsPageDefinition {
  return Object.freeze({
    id: "agents",
    label: messages.pageLabels.agents,
    icon: "routes" as const,
    mount(context: RendererSettingsPageMountContext) {
      const document = context.content.ownerDocument;
      const store = getStore();

      const heading = document.createElement("div");
      heading.className = "settings-section-label";
      heading.textContent = messages.pageLabels.agents;

      const description = document.createElement("p");
      description.style.color = "var(--settings-muted)";
      description.style.fontSize = "13px";
      description.style.lineHeight = "20px";
      description.style.margin = "0 0 8px 0";
      description.textContent = messages.agentsDescription;

      context.content.append(heading, description);

      if (!store) {
        const unavailable = document.createElement("p");
        unavailable.style.color = "var(--settings-muted)";
        unavailable.textContent = messages.runtimeCapabilityNotInstalled;
        context.content.append(unavailable);
        return undefined;
      }

      const entries = options.agents ?? [];
      const list = document.createElement("div");
      const rows = new Map<string, HTMLElement>();

      for (const entry of entries) {
        const row = createAgentRow(entry, messages, store, document);
        rows.set(entry.agent, row);
        list.append(row);
      }

      if (entries.length === 0) {
        const empty = document.createElement("p");
        empty.style.color = "var(--settings-muted)";
        empty.textContent = messages.agentsEmpty;
        context.content.append(empty);
      }

      const footer = document.createElement("div");
      footer.style.marginTop = "20px";
      const resetButton = document.createElement("button");
      resetButton.type = "button";
      resetButton.className = "settings-command-button settings-command-button--secondary";
      resetButton.append(createRendererSettingsIcon("undo", 16), messages.agentsReset);
      resetButton.addEventListener("click", () => store.resetToDefault());
      footer.append(resetButton);

      context.content.append(list, footer);

      return store.subscribe(() => {
        for (const entry of entries) {
          const row = rows.get(entry.agent);
          if (!row) continue;
          const visible = store.isVisible(entry.agent);
          const toggle = row.querySelector(".settings-preference-switch");
          if (toggle) {
            toggle.setAttribute("aria-checked", String(visible));
            toggle.setAttribute(
              "aria-label",
              `${entry.label}: ${visible ? messages.enabled : messages.disabled}`,
            );
          }
          const label = row.querySelector("span[style*='min-width']") as HTMLElement | null;
          if (label) {
            label.textContent = visible ? messages.enabled : messages.disabled;
            label.style.color = visible ? "#4ade80" : "var(--settings-muted)";
          }
          row.style.opacity = visible ? "1" : "0.55";
        }
      });
    },
  });
}

/** Builds page entries from Harness plugin descriptors the renderer already knows. */
export function agentVisibilityEntries(
  agents: readonly { agent: string; description?: string }[],
): readonly AgentVisibilityEntry[] {
  return agents.map(({ agent, description }) => ({
    agent,
    label: rendererAgentLabel(agent),
    description: description ?? agent,
  }));
}
