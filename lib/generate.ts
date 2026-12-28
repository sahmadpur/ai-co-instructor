import * as XLSX from "xlsx";
import mammoth from "mammoth";
import * as cheerio from "cheerio";
import { buildFeedbackPrompt } from "@/lib/anthropic/prompts";
import { DEFAULT_MODEL, getProvider } from "@/lib/anthropic/cost";
import { runAnthropic } from "@/lib/anthropic/generate";
import { runOpenAI } from "@/lib/openai/generate";
import {
  downloadFile,
  exportDriveFile,
  getFileMetadata,
  inferImageMediaType,
  MAX_FILE_BYTES,
} from "@/lib/google/drive";
import {
  FormReadError,
  GOOGLE_FORM_MIME,
  readFormById,
  readFormByUrl,
  type FormRef,
} from "@/lib/google/forms";

const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const GOOGLE_DOC_MIME = "application/vnd.google-apps.document";
const GOOGLE_SHEET_MIME = "application/vnd.google-apps.spreadsheet";
const HTML_MIMES = new Set(["text/html", "application/xhtml+xml"]);
const SQL_MIMES = new Set(["application/sql", "text/x-sql", "text/sql"]);
const PLAIN_MIMES = new Set([
  "text/plain",
  "application/octet-stream",
  "",
]);

const MAX_TEXT_CHARS = 60_000;

export type NormalizedBlock =
  | { kind: "text"; text: string }
  | { kind: "pdf"; data: string; filename: string }
  | { kind: "image"; mediaType: string; data: string };

export interface GenerateInput {
  taskDescription: string;
  feedbackFocus?: string;
  shortAnswerText?: string;
  driveFileIds: string[];
  forms?: FormRef[];
  notes: string[];
  googleAccessToken: string;
  model?: string;
}

export interface GenerateResult {
  feedback: string;
  inputTokens: number;
  outputTokens: number;
  model: string;
}

export interface RunnerArgs {
  blocks: NormalizedBlock[];
  systemPrompt: string;
  model: string;
}

export async function generateForSubmission(
  input: GenerateInput,
): Promise<GenerateResult> {
  const model = input.model ?? process.env.ANTHROPIC_MODEL ?? DEFAULT_MODEL;

  const blocks: NormalizedBlock[] = [];

  if (input.shortAnswerText && input.shortAnswerText.trim().length > 0) {
    blocks.push({
      kind: "text",
      text: `Student's text submission:\n\n${input.shortAnswerText}`,
    });
  }

  // A form that can't be read must not be graded as if it were empty: fail the
  // row when there is nothing else to grade, otherwise mention it in a note.
  const formErrors: FormReadError[] = [];
  const addBlock = async (load: () => Promise<NormalizedBlock | null>) => {
    try {
      const block = await load();
      if (block) blocks.push(block);
    } catch (err) {
      if (!(err instanceof FormReadError)) throw err;
      formErrors.push(err);
    }
  };

  for (const fileId of input.driveFileIds) {
    await addBlock(() => fetchDriveBlock(input.googleAccessToken, fileId));
  }

  for (const form of input.forms ?? []) {
    await addBlock(async () =>
      formTextBlock(await readFormByUrl(input.googleAccessToken, form)),
    );
  }

  if (formErrors.length > 0) {
    if (blocks.length === 0) throw formErrors[0];
    for (const err of formErrors) {
      blocks.push({ kind: "text", text: `(${err.message})` });
    }
  }

  if (input.notes.length > 0) {
    blocks.push({
      kind: "text",
      text: `Additional notes about this submission:\n${input.notes
        .map((n) => `- ${n}`)
        .join("\n")}`,
    });
  }

  return runFeedbackGeneration({
    contentBlocks: blocks,
    taskDescription: input.taskDescription,
    feedbackFocus: input.feedbackFocus,
    model,
  });
}

export interface RunFeedbackGenerationInput {
  contentBlocks: NormalizedBlock[];
  taskDescription: string;
  feedbackFocus?: string;
  model: string;
}

// Shared tail of the generation pipeline: wrap already-built content blocks
// with the system prompt + framing and dispatch to the right provider. Both the
// Drive path (generateForSubmission) and the manual upload path feed through here.
export async function runFeedbackGeneration(
  input: RunFeedbackGenerationInput,
): Promise<GenerateResult> {
  const systemPrompt = buildFeedbackPrompt({
    taskDescription: input.taskDescription,
    feedbackFocus: input.feedbackFocus,
  });

  const blocks: NormalizedBlock[] = [...input.contentBlocks];

  if (blocks.length === 0) {
    blocks.push({
      kind: "text",
      text: "(The student's submission is empty or could not be loaded.)",
    });
  }

  blocks.push({
    kind: "text",
    text: "Now write the feedback for this submission.",
  });

  const provider = getProvider(input.model);
  const runner = provider === "openai" ? runOpenAI : runAnthropic;
  return runner({ blocks, systemPrompt, model: input.model });
}

async function fetchDriveBlock(
  token: string,
  fileId: string,
): Promise<NormalizedBlock | null> {
  let meta;
  try {
    meta = await getFileMetadata(token, fileId);
  } catch (err) {
    return {
      kind: "text",
      text: `(Could not load Drive file ${fileId}: ${
        err instanceof Error ? err.message : String(err)
      })`,
    };
  }

  const size = meta.size ? Number(meta.size) : 0;
  if (size > MAX_FILE_BYTES) {
    return {
      kind: "text",
      text: `(Skipping "${meta.name}" — file is ${(size / 1_048_576).toFixed(
        1,
      )}MB which exceeds the 32MB limit.)`,
    };
  }

  if (meta.mimeType === GOOGLE_FORM_MIME) {
    return formTextBlock(await readFormById(token, fileId, meta.name));
  }

  if (meta.mimeType === GOOGLE_DOC_MIME) {
    const buf = await exportDriveFile(token, fileId, "application/pdf");
    return pdfBlock(buf, meta.name);
  }

  if (meta.mimeType === "application/pdf") {
    const buf = await downloadFile(token, fileId);
    return pdfBlock(buf, meta.name);
  }

  if (meta.mimeType === DOCX_MIME) {
    const buf = await downloadFile(token, fileId);
    return docxToTextBlock(buf, meta.name);
  }

  if (meta.mimeType === XLSX_MIME) {
    const buf = await downloadFile(token, fileId);
    return xlsxToTextBlock(buf, meta.name);
  }

  if (meta.mimeType === GOOGLE_SHEET_MIME) {
    const buf = await exportDriveFile(token, fileId, XLSX_MIME);
    return xlsxToTextBlock(buf, meta.name);
  }

  const imageMediaType = inferImageMediaType(meta.mimeType);
  if (imageMediaType) {
    const buf = await downloadFile(token, fileId);
    return {
      kind: "image",
      mediaType: imageMediaType,
      data: buf.toString("base64"),
    };
  }

  const ext = extensionFromName(meta.name);
  const mime = meta.mimeType ?? "";

  if (HTML_MIMES.has(mime) || ext === "html" || ext === "htm") {
    const buf = await downloadFile(token, fileId);
    return htmlToTextBlock(buf, meta.name);
  }

  if (SQL_MIMES.has(mime) || ext === "sql") {
    const buf = await downloadFile(token, fileId);
    return plainTextBlock(buf, meta.name, "SQL script");
  }

  if (ext === "rmd") {
    const buf = await downloadFile(token, fileId);
    return plainTextBlock(buf, meta.name, "R Markdown document");
  }

  if (ext === "r") {
    const buf = await downloadFile(token, fileId);
    return plainTextBlock(buf, meta.name, "R script");
  }

  if (PLAIN_MIMES.has(mime)) {
    const buf = await downloadFile(token, fileId);
    return plainTextBlock(buf, meta.name, "text file");
  }

  return {
    kind: "text",
    text: `(Skipping "${meta.name}" — unsupported file type ${meta.mimeType}.)`,
  };
}

function formTextBlock(text: string): NormalizedBlock {
  return {
    kind: "text",
    text: `Student's submission (a Google Form the student designed; these are the form's questions, not answers to them):\n\n${truncate(text)}`,
  };
}

function extensionFromName(name: string | null | undefined): string {
  if (!name) return "";
  const dot = name.lastIndexOf(".");
  if (dot < 0) return "";
  return name.slice(dot + 1).toLowerCase();
}

function pdfBlock(buf: Buffer, filename: string): NormalizedBlock {
  return {
    kind: "pdf",
    data: buf.toString("base64"),
    filename,
  };
}

async function docxToTextBlock(
  buf: Buffer,
  filename: string,
): Promise<NormalizedBlock> {
  try {
    const { value } = await mammoth.extractRawText({ buffer: buf });
    const text = truncate(value.trim());
    if (!text) {
      return {
        kind: "text",
        text: `(File "${filename}" appears to be empty.)`,
      };
    }
    return {
      kind: "text",
      text: `Student's submission "${filename}" (Word document, text extracted):\n\n${text}`,
    };
  } catch (err) {
    return {
      kind: "text",
      text: `(Could not parse "${filename}" as docx: ${
        err instanceof Error ? err.message : String(err)
      })`,
    };
  }
}

function xlsxToTextBlock(buf: Buffer, filename: string): NormalizedBlock {
  try {
    const wb = XLSX.read(buf, { type: "buffer" });
    const sections: string[] = [];
    for (const sheetName of wb.SheetNames) {
      const sheet = wb.Sheets[sheetName];
      if (!sheet) continue;
      const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false });
      if (csv.trim().length === 0) continue;
      sections.push(`## Sheet: ${sheetName}\n${csv}`);
    }
    const joined = sections.join("\n\n");
    if (!joined) {
      return {
        kind: "text",
        text: `(Spreadsheet "${filename}" has no readable cells.)`,
      };
    }
    return {
      kind: "text",
      text: `Student's submission "${filename}" (spreadsheet, exported as CSV per sheet):\n\n${truncate(
        joined,
      )}`,
    };
  } catch (err) {
    return {
      kind: "text",
      text: `(Could not parse "${filename}" as spreadsheet: ${
        err instanceof Error ? err.message : String(err)
      })`,
    };
  }
}

function htmlToTextBlock(buf: Buffer, filename: string): NormalizedBlock {
  try {
    const $ = cheerio.load(buf.toString("utf8"));
    $("script, style, noscript, template").remove();
    const body = $("body").first();
    const raw = body.length > 0 ? body.text() : $.root().text();
    const text = raw
      .replace(/ /g, " ")
      .replace(/[ \t]+/g, " ")
      .replace(/\n[ \t]+/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (!text) {
      return {
        kind: "text",
        text: `(File "${filename}" appears to be empty.)`,
      };
    }
    return {
      kind: "text",
      text: `Student's submission "${filename}" (HTML, text extracted):\n\n${truncate(
        text,
      )}`,
    };
  } catch (err) {
    return {
      kind: "text",
      text: `(Could not parse "${filename}" as HTML: ${
        err instanceof Error ? err.message : String(err)
      })`,
    };
  }
}

function plainTextBlock(
  buf: Buffer,
  filename: string,
  label: string,
): NormalizedBlock {
  const text = buf.toString("utf8").replace(/\r\n/g, "\n").trim();
  if (!text) {
    return {
      kind: "text",
      text: `(File "${filename}" appears to be empty.)`,
    };
  }
  return {
    kind: "text",
    text: `Student's submission "${filename}" (${label}):\n\n${truncate(text)}`,
  };
}

function truncate(s: string): string {
  if (s.length <= MAX_TEXT_CHARS) return s;
  return `${s.slice(0, MAX_TEXT_CHARS)}\n\n[…truncated, original was ${s.length} characters]`;
}
