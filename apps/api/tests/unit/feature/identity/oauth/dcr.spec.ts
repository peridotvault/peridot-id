import {
  isLoopbackRedirectUri,
  isMcpClientEnabled,
  mcpDcrEnabled,
  parseMcpClients,
  resolveMcpClient,
  sealDynamicMcpClient,
  unsealDynamicMcpClient,
  validateDynamicClientRegistration,
} from "../../../../../src/shared/mcp-clients";

const SECRET = "test-access-secret";
const LOOPBACK = "http://localhost:53682/callback";

describe("loopback dynamic MCP clients", () => {
  it("seals and unseals a validated loopback client, rejecting tampering", () => {
    const client = sealDynamicMcpClient(
      { client_name: "Claude Code", redirect_uris: [LOOPBACK, "http://[::1]:53684/cb"] },
      SECRET,
    );
    expect(client.clientId.startsWith("dcr_")).toBe(true);
    expect(client.name).toBe("Claude Code");
    expect(client.redirectUris).toEqual([LOOPBACK, "http://[::1]:53684/cb"]);
    expect(unsealDynamicMcpClient(client.clientId, SECRET)).toEqual(client);
    expect(unsealDynamicMcpClient(client.clientId, "other-secret")).toBeNull();
    // Tamper with the payload part.
    const tampered = client.clientId.replace(/^dcr_./, (m) => `dcr_${m.endsWith("A") ? "B" : "A"}`);
    expect(unsealDynamicMcpClient(tampered, SECRET)).toBeNull();
    expect(unsealDynamicMcpClient("claude", SECRET)).toBeNull();
    expect(unsealDynamicMcpClient("dcr_not-a-token", SECRET)).toBeNull();
  });

  it("resolves configured clients, dynamic clients and the []/malformed kill switch", () => {
    const dynamic = sealDynamicMcpClient({ client_name: "Codex", redirect_uris: [LOOPBACK] }, SECRET);
    expect(resolveMcpClient(undefined, "chatgpt", SECRET)?.name).toBe("ChatGPT");
    expect(isMcpClientEnabled(undefined, dynamic.clientId, SECRET)).toBe(true);
    expect(isMcpClientEnabled(undefined, dynamic.clientId)).toBe(false);
    expect(isMcpClientEnabled("[]", dynamic.clientId, SECRET)).toBe(false);
    expect(isMcpClientEnabled("{bad json", dynamic.clientId, SECRET)).toBe(false);
    const listed = JSON.stringify([{ clientId: "local-cli", name: "Local", redirectUris: [LOOPBACK] }]);
    expect(resolveMcpClient(listed, "local-cli", SECRET)?.name).toBe("Local");
    expect(isMcpClientEnabled(listed, dynamic.clientId, SECRET)).toBe(true);
    expect(mcpDcrEnabled(undefined)).toBe(true);
    expect(mcpDcrEnabled("")).toBe(true);
    expect(mcpDcrEnabled("[]")).toBe(false);
    expect(mcpDcrEnabled("{bad")).toBe(false);
  });

  it("accepts only loopback http(s) redirect URIs and validates metadata", () => {
    expect(isLoopbackRedirectUri("http://localhost:1234/callback")).toBe(true);
    expect(isLoopbackRedirectUri("https://127.0.0.1/cb")).toBe(true);
    expect(isLoopbackRedirectUri("http://[::1]:9999/cb")).toBe(true);
    expect(isLoopbackRedirectUri("https://evil.example/cb")).toBe(false);
    expect(isLoopbackRedirectUri("http://localhost.evil.example/cb")).toBe(false);
    expect(isLoopbackRedirectUri("http://user@localhost/cb")).toBe(false);
    expect(isLoopbackRedirectUri("http://localhost/cb#x")).toBe(false);
    expect(isLoopbackRedirectUri("javascript:alert(1)")).toBe(false);
    expect(isLoopbackRedirectUri("x".repeat(513))).toBe(false);
    const ok = validateDynamicClientRegistration({
      client_name: "  Local\u0000 Agent  ",
      redirect_uris: [LOOPBACK],
    });
    expect(ok.name).toBe("Local Agent");
    expect(parseMcpClients(undefined).map((c) => c.clientId)).toEqual(["claude", "chatgpt"]);
  });
});
