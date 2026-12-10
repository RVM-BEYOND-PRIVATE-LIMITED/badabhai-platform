import { describe, expect, it } from "vitest";
import { BadRequestException } from "@nestjs/common";
import { ZodValidationPipe } from "../common/pipes/zod-validation.pipe";
import { OtpRequestSchema, OtpVerifySchema } from "./auth.dto";
import { PinResetRequestSchema } from "./pin.dto";

/**
 * PL-K24 (W-10) — the two worker routes that text a code take an Indian mobile only: "+91" and ten
 * digits starting 6 to 9. Anything else is a 400 at the pipe, before the route runs.
 */
describe("worker code requests take an Indian mobile only (PL-K24, W-10)", () => {
  const routes = [
    ["POST /auth/otp/request", new ZodValidationPipe(OtpRequestSchema)],
    ["POST /auth/pin/reset/request", new ZodValidationPipe(PinResetRequestSchema)],
  ] as const;

  for (const [route, pipe] of routes) {
    it(`${route} accepts an Indian mobile`, () => {
      expect(pipe.transform({ phone: "+919876543210" })).toEqual({ phone: "+919876543210" });
      expect(pipe.transform({ phone: "+916000000000" })).toEqual({ phone: "+916000000000" });
    });

    it.each([
      "+915876543210",
      "+910987654321",
      "+910000000000",
      "+447911123456",
      "+14155552671",
      "+9198765432",
      "9876543210",
    ])(`${route} refuses %s with a 400`, (phone) => {
      expect(() => pipe.transform({ phone })).toThrow(BadRequestException);
    });
  }

  it("verify keeps the plain E.164 shape (it sends nothing)", () => {
    const pipe = new ZodValidationPipe(OtpVerifySchema);
    expect(pipe.transform({ phone: "+447911123456", otp: "123456" })).toMatchObject({
      phone: "+447911123456",
    });
  });
});
