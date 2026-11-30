import type {
  ResponseCreateParamsNonStreaming,
  ResponseInputContent,
  ResponseInputItem,
} from "openai/resources/responses/responses";
import { getOpenAI } from "./client";
import type {
  GenerateResult,
  NormalizedBlock,
  RunnerArgs,
} from "@/lib/generate";

// Reasoning models (o-series, gpt-5.x and gpt-6 families) burn output budget on internal
// thinking before producing visible text, so they need a much larger
// max_output_tokens than chat models. The `reasoning.effort` knob bounds that
// spend; "medium" matches the Anthropic runner.
const REASONING_MODEL = /^(o\d|gpt-[5-9])/;
const MAX_OUTPUT_PLAIN = 2048;
const MAX_OUTPUT_REASONING = 8192;
const EFFORT = "medium";

export async function runOpenAI(args: RunnerArgs): Promise<GenerateResult> {
  const { blocks, systemPrompt, model } = args;
  const openai = getOpenAI();

  const content: ResponseInputContent[] = blocks.map(toOpenAIContent);
  const input: ResponseInputItem[] = [{ role: "user", content }];

  const isReasoning = REASONING_MODEL.test(model);

  const params: ResponseCreateParamsNonStreaming = {
    model,
    instructions: systemPrompt,
    input,
    max_output_tokens: isReasoning ? MAX_OUTPUT_REASONING : MAX_OUTPUT_PLAIN,
  };
  if (isReasoning) {
    params.reasoning = { effort: EFFORT };
  }

  const response = await openai.responses.create(params);

  // Mirror the Anthropic runner: a cut-off or empty answer fails the row
  // instead of being stored as "generated" feedback.
  if (response.status === "incomplete") {
    const why = response.incomplete_details?.reason ?? "unknown reason";
    throw new Error(`model output incomplete: ${why}`);
  }
  const feedback = response.output_text.trim();
  if (!feedback) {
    throw new Error(`model returned no text (status: ${response.status ?? "unknown"})`);
  }

  return {
    feedback,
    inputTokens: response.usage?.input_tokens ?? 0,
    outputTokens: response.usage?.output_tokens ?? 0,
    model,
  };
}

function toOpenAIContent(b: NormalizedBlock): ResponseInputContent {
  switch (b.kind) {
    case "text":
      return { type: "input_text", text: b.text };
    case "pdf":
      return {
        type: "input_file",
        filename: b.filename,
        file_data: `data:application/pdf;base64,${b.data}`,
      };
    case "image":
      return {
        type: "input_image",
        image_url: `data:${b.mediaType};base64,${b.data}`,
        detail: "auto",
      };
  }
}
