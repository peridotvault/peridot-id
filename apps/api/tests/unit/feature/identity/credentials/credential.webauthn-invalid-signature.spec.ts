// H1 live library fixture: a structurally valid WebAuthn assertion whose
// signature is cryptographically wrong makes SimpleWebAuthn resolve
// `{ verified: false }` (not throw). The service must reject it before any
// authority update or success log.
import { generateKeyPairSync, sign, createHash } from "node:crypto";
import { verifyAuthenticationResponse } from "@simplewebauthn/server";
import { CredentialService } from "../../../../../src/modules/identity/services/credentials/credential.service";
import { mockRevocations, mockSecurity } from "../../../../fixtures/factories";

const PID = "ifal@pid";
const RP_ID = "localhost";
const ORIGIN = "http://localhost:3302";
const CHALLENGE = "live-invalid-signature-challenge";

function coseKeyFor(x: Buffer, y: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]),
    x,
    Buffer.from([0x22, 0x58, 0x20]),
    y,
  ]);
}

function b64url(value: Buffer | string): string {
  return Buffer.from(value).toString("base64url");
}

describe("H1 real SimpleWebAuthn invalid signature fixture", () => {
  it("verifyAuthenticationResponse resolves verified:false and loginFinish rejects with no side effects", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
    const coseKey = coseKeyFor(Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url"));

    const clientDataJSON = JSON.stringify({
      type: "webauthn.get",
      challenge: CHALLENGE,
      origin: ORIGIN,
      crossOrigin: false,
    });
    const authenticatorData = Buffer.concat([
      createHash("sha256").update(RP_ID).digest(),
      Buffer.from([0x05]), // UP | UV
      Buffer.from([0, 0, 0, 0]), // signCount
    ]);
    // Structurally valid DER ECDSA signature over *different* bytes → false.
    const wrongSignature = sign("sha256", Buffer.from("a different signed message"), {
      key: privateKey,
      dsaEncoding: "der",
    });
    const credential = {
      id: "cred-live",
      rawId: "cred-live",
      type: "public-key" as const,
      response: {
        clientDataJSON: b64url(clientDataJSON),
        authenticatorData: b64url(authenticatorData),
        signature: b64url(wrongSignature),
      },
    };

    // Sanity: the installed library resolves false instead of throwing.
    const libResult = await verifyAuthenticationResponse({
      response: credential as never,
      expectedChallenge: CHALLENGE,
      expectedOrigin: ORIGIN,
      expectedRPID: RP_ID,
      credential: { id: "cred-live", publicKey: new Uint8Array(coseKey), counter: 0 },
    });
    expect(libResult.verified).toBe(false);

    const security = mockSecurity();
    const authority = {
      id: "auth-1",
      pid: PID,
      type: "secp256r1",
      publicKey: coseKey,
      credentialId: "cred-live",
      status: "active",
      createdAt: new Date(),
      lastUsedAt: null,
    };
    const authorityUpdate = jest.fn(async () => authority);
    const prisma: Record<string, any> = {
      identity: { findUnique: jest.fn(async () => ({ status: "active" })) },
      credentialChallenge: {
        findFirst: jest.fn(async () => ({
          id: "login-1",
          pid: null,
          kind: "login",
          challenge: CHALLENGE,
          expiresAt: new Date(Date.now() + 60_000),
          consumedAt: null,
        })),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      authority: {
        findFirst: jest.fn(async () => authority),
        update: authorityUpdate,
      },
    };
    const config = { get: (key: string) => (key === "WEBAUTHN_RP_ID" ? RP_ID : key === "API_URL" ? "http://localhost:3300" : undefined) };
    const service = new CredentialService(prisma as never, config as never, security as never, mockRevocations() as never);

    await expect(service.loginFinish({ authenticationId: "login-1", credential })).rejects.toThrow(
      "Authentication failed verification",
    );
    expect(authorityUpdate).not.toHaveBeenCalled();
    expect(security.log).not.toHaveBeenCalledWith(PID, "credential.login.succeeded", expect.anything());
  });
});
