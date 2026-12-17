/// Every review runs on this model through Carbon's own Vercel AI Gateway key, never the owner's connection.
export const reviewModel = { harness: "fx", provider: "vercel", model: "openai/gpt-6.2-sol", effort: "medium" };

/// The simulated driver only ships a fake `claude`, so local demos keep reviewing through it.
export const simulatedReviewModel = { harness: "claude_code", provider: "anthropic" };

/// Carbon's gateway key, read from the server's environment on every call so a rotated secret
/// takes effect without a restart.
export function reviewGatewayKey() {
  return globalThis.process?.env?.CARBON_REVIEW_GATEWAY_KEY || null;
}
