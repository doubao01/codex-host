/** Stop-reason mapping between the OpenAI and Anthropic wire formats. */
export function openAiStopReasonToAnthropic(
  reason: string | null | undefined,
): "end_turn" | "max_tokens" | "tool_use" {
  if (reason === "length") return "max_tokens";
  if (reason === "tool_calls") return "tool_use";
  return "end_turn";
}
