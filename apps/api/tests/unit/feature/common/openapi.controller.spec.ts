import { ServiceUnavailableException } from "@nestjs/common";
import { readFileSync } from "fs";
import { OpenApiController } from "../../../../src/modules/platform/api/openapi/openapi.controller";

jest.mock("fs", () => {
  const actual = jest.requireActual("fs");
  return { ...actual, readFileSync: jest.fn(actual.readFileSync), existsSync: actual.existsSync };
});

function fakeRes() {
  const out = { type: "", sent: undefined as unknown };
  const res = {
    type(t: string) {
      out.type = t;
      return res;
    },
    send(body: unknown) {
      out.sent = body;
      return res;
    },
  };
  return { res: res as never, out };
}

describe("OpenApiController (L2)", () => {
  it("caches the spec file after the first read", () => {
    const readMock = readFileSync as unknown as jest.Mock;
    readMock.mockClear();
    const controller = new OpenApiController();
    const first = fakeRes();
    const second = fakeRes();
    controller.spec(first.res);
    controller.spec(second.res);
    expect(readMock).toHaveBeenCalledTimes(1);
    expect(first.out.type).toBe("application/yaml");
    expect(typeof first.out.sent).toBe("string");
    expect(second.out.sent).toBe(first.out.sent);
  });

  it("maps a failed read to 503 instead of an unhandled 500", () => {
    const readMock = readFileSync as unknown as jest.Mock;
    readMock.mockImplementationOnce(() => {
      throw new Error("ENOENT");
    });
    const controller = new OpenApiController();
    const { res } = fakeRes();
    let thrown: unknown;
    try {
      controller.spec(res);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(ServiceUnavailableException);
    expect((thrown as ServiceUnavailableException).getStatus()).toBe(503);
  });
});
