import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startSurveys, stopSurveys } from "./surveys";

const identity = vi.fn();
const web = vi.fn();
vi.mock("@/lib/transport", () => ({ invoke: () => identity(), isWebClient: () => web() }));

const sdk = { init: vi.fn(), opt_out_capturing: vi.fn(), shutdown: vi.fn(async () => {}) };
vi.mock("posthog-js", () => ({ PostHog: class { constructor() { return sdk; } } }));

const allowed = {
  key: "phc_test",
  host: "https://us.i.posthog.com",
  distinctId: "2f1c",
  personProperties: { source: "app" },
};

beforeEach(() => {
  vi.clearAllMocks();
  identity.mockResolvedValue(allowed);
  web.mockReturnValue(false);
});
afterEach(stopSurveys);

it("starts nothing where Rust refuses or in a browser", async () => {
  identity.mockResolvedValueOnce(null);
  await startSurveys();
  web.mockReturnValue(true);
  await startSurveys();
  expect(identity).toHaveBeenCalledTimes(1);
  expect(sdk.init).not.toHaveBeenCalled();
});

it("cancels a pending identity on opt-out", async () => {
  const started = startSurveys();
  stopSurveys();
  await started;
  expect(sdk.init).not.toHaveBeenCalled();
});

it("joins the app identity and stops surveys and error capture live", async () => {
  await startSurveys();
  expect(sdk.init).toHaveBeenCalledWith(
    "phc_test",
    expect.objectContaining({ bootstrap: { distinctID: "2f1c" }, capture_exceptions: false, request_batching: false }),
  );
  const { before_send } = sdk.init.mock.calls[0][1];
  expect(before_send({ event: "$exception" })).toBeNull();
  expect(before_send({ event: "survey shown" })).toBeTruthy();
  stopSurveys();
  expect(sdk.opt_out_capturing).toHaveBeenCalledOnce();
  expect(sdk.shutdown).toHaveBeenCalledOnce();
  expect(before_send({ event: "survey sent" })).toBeNull();
  await startSurveys();
  expect(sdk.init).toHaveBeenCalledTimes(2);
});
