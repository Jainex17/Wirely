"use client";

import { useState, useSyncExternalStore } from "react";
import { CANONICAL_APP_ORIGIN } from "@/lib/appUrl";
import { buildConnectSnippet, MCP_CLIENTS, type McpClientId } from "@/lib/mcp/connectSnippet";
import styles from "./landing.module.css";

const noopSubscribe = () => () => {};

const TABS = [...MCP_CLIENTS, { id: "ask", label: "Ask agent" }] as const;

/** For any agent: it reads the docs, which hold the steps for each client, and sets itself up. */
const askPrompt = (origin: string) =>
  `Connect yourself to Wirely, a design canvas you draw on over MCP. Read ${origin}/docs and ` +
  `follow the steps for the client you run in. The server is ${origin}/api/mcp. Tell me when to ` +
  "click Authorize.";

/**
 * The connect command for each agent, from the same builder the signed-in home
 * page and the settings use, and a prompt that has the agent do it instead. The
 * static HTML names the canonical server, and a self-hosted copy swaps in its
 * own origin once it loads.
 */
export default function LandingConnect() {
  const [clientId, setClientId] = useState<McpClientId | "ask">("claude-code");
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const origin = useSyncExternalStore(
    noopSubscribe,
    () => window.location.origin,
    () => CANONICAL_APP_ORIGIN,
  );
  const steps = clientId === "ask" ? null : buildConnectSnippet(clientId, `${origin}/api/mcp`);
  const snippet = steps ? steps.snippet : askPrompt(origin);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  };

  return (
    <div>
      <div className={styles.tabs} role="group" aria-label="Your agent">
        {TABS.map((client) => (
          <button
            key={client.id}
            type="button"
            aria-pressed={client.id === clientId}
            onClick={() => {
              setClientId(client.id);
              setCopyState("idle");
            }}
          >
            {client.label}
          </button>
        ))}
      </div>
      <div className={styles.command}>
        <code key={clientId}>{snippet}</code>
        <button type="button" onClick={() => void copy()} className={styles.primary}>
          {copyState === "copied" ? "Copied" : "Copy"}
        </button>
      </div>
      <p className={styles.next} aria-live="polite">
        {copyState === "failed" ? "Could not copy. Select the text instead. " : null}
        {steps?.installUrl ? (
          <>
            <a href={steps.installUrl}>Add to Cursor</a> in one click, or put the line above in
            ~/.cursor/mcp.json under &quot;mcpServers&quot;.{" "}
          </>
        ) : null}
        {steps && !steps.installUrl ? "Run it in your terminal. " : null}
        {steps
          ? steps.next
          : "Paste it into any coding agent. It adds the server itself, and you approve it in the browser. Some agents need a restart to see it."}
      </p>
    </div>
  );
}
