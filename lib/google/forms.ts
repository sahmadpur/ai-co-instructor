// Reads a Google Form that a student built and handed in (the form itself is the
// submission; responses to it are never read). Two sources:
//  1. Forms API forms.get, needs the form's own id (edit link / Drive file id).
//     Covered by the drive.readonly scope, but the Google Forms API must be
//     enabled in the Google Cloud project.
//  2. The public respondent page, for published links (/d/e/…, forms.gle) or
//     when the API refuses. Its embedded data is undocumented, so parse loosely.

const API = "https://forms.googleapis.com/v1/forms";
export const GOOGLE_FORM_MIME = "application/vnd.google-apps.form";
const FORM_HOSTS = new Set(["docs.google.com", "forms.gle"]);
const MAX_REDIRECTS = 5;

export interface FormRef {
  url: string;
  title?: string;
}

// `message` is shown to the teacher on the failed row.
export class FormReadError extends Error {}

interface ChoiceQuestion {
  type?: string;
  options?: {
    value?: string;
    isOther?: boolean;
    goToAction?: string;
    goToSectionId?: string;
  }[];
}

interface FormQuestion {
  required?: boolean;
  grading?: {
    pointValue?: number;
    correctAnswers?: { answers?: { value?: string }[] };
  };
  choiceQuestion?: ChoiceQuestion;
  textQuestion?: { paragraph?: boolean };
  scaleQuestion?: {
    low?: number;
    high?: number;
    lowLabel?: string;
    highLabel?: string;
  };
  dateQuestion?: { includeTime?: boolean };
  timeQuestion?: { duration?: boolean };
  fileUploadQuestion?: object;
  rowQuestion?: { title?: string };
  ratingQuestion?: { ratingScaleLevel?: number };
}

export interface GoogleForm {
  info?: { title?: string; documentTitle?: string; description?: string };
  settings?: { quizSettings?: { isQuiz?: boolean } };
  items?: {
    itemId?: string;
    title?: string;
    description?: string;
    questionItem?: { question?: FormQuestion; image?: object };
    questionGroupItem?: {
      questions?: FormQuestion[];
      grid?: { columns?: ChoiceQuestion };
    };
    pageBreakItem?: object;
    textItem?: object;
    imageItem?: object;
    videoItem?: object;
  }[];
}

function parseUrl(url: string): URL | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u : null;
  } catch {
    return null;
  }
}

export function isFormUrl(url: string): boolean {
  const u = parseUrl(url);
  if (!u) return false;
  if (u.hostname === "forms.gle") return true;
  return u.hostname === "docs.google.com" && /\/forms\//.test(u.pathname);
}

// The API id, or null for published (/d/e/…) and short links, which don't
// contain it.
export function formIdFromUrl(url: string): string | null {
  const u = parseUrl(url);
  // Classroom sometimes reports a form attachment as drive.google.com/open?id=…
  if (u?.hostname === "drive.google.com") return u.searchParams.get("id");
  if (!u || u.hostname !== "docs.google.com") return null;
  const m = u.pathname.match(/\/forms\/(?:u\/\d+\/)?d\/([\w-]+)/);
  return m && m[1] !== "e" ? m[1] : null;
}

export async function readFormByUrl(
  token: string,
  ref: FormRef,
): Promise<string> {
  const id = formIdFromUrl(ref.url);
  return id
    ? readFormById(token, id, ref.title)
    : describeForm(await fetchPublicForm(ref.url, ref.title));
}

export async function readFormById(
  token: string,
  formId: string,
  title?: string,
): Promise<string> {
  const res = await fetch(`${API}/${encodeURIComponent(formId)}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (res.ok) return describeForm((await res.json()) as GoogleForm);

  const body = await res.text();
  console.error("forms.get failed", res.status, body.slice(0, 300));
  try {
    return describeForm(
      await fetchPublicForm(
        `https://docs.google.com/forms/d/${encodeURIComponent(formId)}/viewform`,
        title,
      ),
    );
  } catch {
    throw new FormReadError(apiErrorMessage(res.status, body, title));
  }
}

function apiErrorMessage(status: number, body: string, title?: string): string {
  const name = title ? `"${title}"` : "the student's form";
  if (/SERVICE_DISABLED|has not been used in project/.test(body)) {
    return `Could not read ${name}: the Google Forms API is not enabled in this app's Google Cloud project.`;
  }
  if (status === 401) {
    return `Could not read ${name}: the Google sign-in has expired. Sign in again and regenerate.`;
  }
  if (status === 403 || status === 404) {
    return `Could not read ${name}: you don't have access to it. Ask the student to share the form with you, then regenerate.`;
  }
  return `Could not read ${name}: Google Forms returned error ${status}. Try regenerating.`;
}

// Fetches without credentials. Redirects are followed by hand so a
// student-supplied link can only ever lead to a Google Forms host.
async function fetchPublicForm(
  url: string,
  title?: string,
): Promise<GoogleForm> {
  const unreadable = new FormReadError(
    `Could not read ${title ? `"${title}"` : "the student's form"}: the link does not open a published form. Ask the student to publish it with responders set to "Anyone with the link", then regenerate.`,
  );
  let next = url;
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const u = parseUrl(next);
    if (!u || !FORM_HOSTS.has(u.hostname)) throw unreadable;
    u.protocol = "https:";
    u.port = "";
    const res = await fetch(u, { redirect: "manual", cache: "no-store" });
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      next = new URL(location, u).toString();
      continue;
    }
    // Limited to signed-in users (typically the school's domain). Google accepts
    // only a browser session here, not the teacher's OAuth token.
    if (res.status === 401 || res.status === 403) {
      throw new FormReadError(
        `Could not read ${title ? `"${title}"` : "the student's form"}: it only opens for signed-in users. Ask the student to set responders to "Anyone with the link", then regenerate.`,
      );
    }
    const form = res.ok ? parsePublicForm(await res.text()) : null;
    if (!form) throw unreadable;
    return form;
  }
  throw unreadable;
}

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asString = (v: unknown): string | undefined =>
  typeof v === "string" && v ? v : undefined;

// Item type codes used in FB_PUBLIC_LOAD_DATA_.
const PUBLIC_CHOICE: Record<number, string> = {
  2: "RADIO",
  3: "DROP_DOWN",
  4: "CHECKBOX",
};

// An option's jump target: a section's item id, or a negative action code.
function publicGoTo(v: unknown) {
  if (typeof v !== "number") return {};
  if (v >= 0) return { goToSectionId: String(v) };
  if (v === -1) return { goToAction: "RESTART_FORM" };
  if (v === -3) return { goToAction: "SUBMIT_FORM" };
  return { goToAction: "NEXT_SECTION" };
}

export function parsePublicForm(html: string): GoogleForm | null {
  const m = html.match(/FB_PUBLIC_LOAD_DATA_\s*=\s*(\[[\s\S]*?\])\s*;\s*<\/script>/);
  if (!m) return null;
  let data: unknown[];
  try {
    data = asArray(JSON.parse(m[1]));
  } catch {
    return null;
  }
  const root = asArray(data[1]);
  if (root.length === 0) return null;

  const items = asArray(root[1]).map((raw) => {
    const it = asArray(raw);
    const type = Number(it[3]);
    const entries = asArray(it[4]).map(asArray);
    const q = entries[0] ?? [];
    const base = {
      itemId: String(it[0]),
      title: asString(it[1]),
      description: asString(it[2]),
    };
    const options = asArray(q[1]).map((o) => {
      const opt = asArray(o);
      return { value: asString(opt[0]), isOther: opt[4] === 1, ...publicGoTo(opt[2]) };
    });
    const labels = asArray(q[3]);
    const question = (kind: FormQuestion) => ({
      ...base,
      questionItem: { question: { required: q[2] === 1, ...kind } },
    });

    if (PUBLIC_CHOICE[type]) {
      return question({ choiceQuestion: { type: PUBLIC_CHOICE[type], options } });
    }
    switch (type) {
      case 0:
      case 1:
        return question({ textQuestion: { paragraph: type === 1 } });
      case 5:
        return question({
          scaleQuestion: {
            low: Number(options[0]?.value),
            high: Number(options.at(-1)?.value),
            lowLabel: asString(labels[0]),
            highLabel: asString(labels[1]),
          },
        });
      case 6:
        return { ...base, textItem: {} };
      case 7:
        return {
          ...base,
          questionGroupItem: {
            questions: entries.map((e) => ({
              required: e[2] === 1,
              rowQuestion: { title: asString(asArray(e[3])[0]) },
            })),
            grid: { columns: { options } },
          },
        };
      case 8:
        return { ...base, pageBreakItem: {} };
      case 9:
        return question({ dateQuestion: {} });
      case 10:
        return question({ timeQuestion: {} });
      case 11:
        return { ...base, imageItem: {} };
      case 12:
        return { ...base, videoItem: {} };
      case 13:
        return question({ fileUploadQuestion: {} });
      case 18:
        return question({ ratingQuestion: { ratingScaleLevel: options.length } });
      default:
        return entries.length > 0 ? question({}) : { ...base, textItem: {} };
    }
  });

  return {
    info: {
      title: asString(root[8]) ?? asString(data[3]),
      description: asString(root[0]),
    },
    items,
  };
}

const CHOICE_LABEL: Record<string, string> = {
  RADIO: "single choice",
  CHECKBOX: "multiple choice, several answers allowed",
  DROP_DOWN: "dropdown, single choice",
};

function questionType(q: FormQuestion): string {
  if (q.choiceQuestion) {
    return CHOICE_LABEL[q.choiceQuestion.type ?? ""] ?? "choice";
  }
  if (q.textQuestion) {
    return q.textQuestion.paragraph ? "long text answer" : "short text answer";
  }
  if (q.scaleQuestion) {
    const { low, high, lowLabel, highLabel } = q.scaleQuestion;
    const end = (n?: number, label?: string) =>
      `${n ?? 0}${label ? ` (${label})` : ""}`;
    return `linear scale from ${end(low, lowLabel)} to ${end(high, highLabel)}`;
  }
  if (q.ratingQuestion) {
    return `rating out of ${q.ratingQuestion.ratingScaleLevel ?? "?"}`;
  }
  if (q.dateQuestion) return q.dateQuestion.includeTime ? "date and time" : "date";
  if (q.timeQuestion) return q.timeQuestion.duration ? "duration" : "time";
  if (q.fileUploadQuestion) return "file upload";
  return "unknown question type";
}

export function describeForm(form: GoogleForm): string {
  const lines: string[] = [];
  const items = form.items ?? [];
  const sectionTitles = new Map(
    items
      .filter((i) => i.pageBreakItem)
      .map((i) => [i.itemId, i.title || "untitled section"]),
  );

  lines.push(
    `Form title: ${form.info?.title || form.info?.documentTitle || "(untitled)"}`,
  );
  if (form.info?.description) {
    lines.push(`Form description: ${form.info.description}`);
  }
  if (form.settings?.quizSettings?.isQuiz) lines.push("The form is a quiz.");

  let n = 0;
  for (const item of items) {
    const title = item.title || "(no title)";
    lines.push("");
    if (item.questionItem) {
      const q = item.questionItem.question ?? {};
      lines.push(
        `Question ${++n}: ${title} [${questionType(q)}; ${q.required ? "required" : "optional"}]`,
      );
      if (item.description) lines.push(`Help text: ${item.description}`);
      if (item.questionItem.image) lines.push("(An image is attached, not shown here.)");
      for (const o of q.choiceQuestion?.options ?? []) {
        const target = o.goToSectionId
          ? ` -> goes to section "${sectionTitles.get(o.goToSectionId) ?? "?"}"`
          : o.goToAction === "SUBMIT_FORM"
            ? " -> submits the form"
            : o.goToAction === "RESTART_FORM"
              ? " -> restarts the form"
              : "";
        lines.push(`- ${o.isOther ? "Other (free text)" : (o.value ?? "")}${target}`);
      }
      const correct = (q.grading?.correctAnswers?.answers ?? [])
        .map((a) => a.value)
        .filter(Boolean);
      if (correct.length > 0) lines.push(`Correct answer: ${correct.join("; ")}`);
      if (q.grading?.pointValue) lines.push(`Points: ${q.grading.pointValue}`);
    } else if (item.questionGroupItem) {
      const { questions = [], grid } = item.questionGroupItem;
      lines.push(`Question ${++n}: ${title} [grid]`);
      if (item.description) lines.push(`Help text: ${item.description}`);
      lines.push(
        `Columns: ${(grid?.columns?.options ?? []).map((o) => o.value).join(" | ")}`,
      );
      for (const row of questions) {
        lines.push(
          `- Row: ${row.rowQuestion?.title ?? ""} [${row.required ? "required" : "optional"}]`,
        );
      }
    } else {
      const kind = item.pageBreakItem
        ? "Section"
        : item.imageItem
          ? "Image (not shown here)"
          : item.videoItem
            ? "Video (not shown here)"
            : "Text";
      lines.push(`${kind}: ${title}`);
      if (item.description) lines.push(item.description);
    }
  }
  if (n === 0) lines.push("", "(The form contains no questions.)");
  return lines.join("\n");
}
