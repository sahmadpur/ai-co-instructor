import type {
  StudentSubmission,
  SubmissionAttachment,
} from "./classroom";
import { isFormUrl, type FormRef } from "./forms";

export type SubmissionType =
  | "text"
  | "gdoc"
  | "pdf"
  | "image"
  | "form"
  | "mixed"
  | "none";

export interface ClassifiedSubmission {
  submissionType: SubmissionType;
  submissionPreview: string;
  shortAnswerText?: string;
  driveFileIds: string[];
  // Google Forms the student built and attached (or linked) as their work.
  forms: FormRef[];
  notes: string[];
}

export function classifySubmission(
  sub: StudentSubmission,
): ClassifiedSubmission {
  if (sub.state === "NEW" || sub.state === "CREATED") {
    return {
      submissionType: "none",
      submissionPreview: "(not turned in)",
      driveFileIds: [],
      forms: [],
      notes: [],
    };
  }

  const shortAnswer = sub.shortAnswerSubmission?.answer?.trim();
  const attachments = sub.assignmentSubmission?.attachments ?? [];

  const driveFileIds: string[] = [];
  const forms: FormRef[] = [];
  const notes: string[] = [];
  const kinds = new Set<SubmissionType>();

  if (shortAnswer) kinds.add("text");

  for (const att of attachments) {
    classifyAttachment(att, driveFileIds, forms, notes, kinds);
  }

  if (kinds.size === 0) {
    return {
      submissionType: "none",
      submissionPreview: "(empty submission)",
      driveFileIds: [],
      forms: [],
      notes,
    };
  }

  const submissionType: SubmissionType =
    kinds.size === 1 ? [...kinds][0] : "mixed";

  let preview = "";
  if (shortAnswer) {
    preview = shortAnswer.slice(0, 300);
    if (shortAnswer.length > 300) preview += "…";
  } else if (driveFileIds.length > 0) {
    preview = `${driveFileIds.length} file attachment${
      driveFileIds.length === 1 ? "" : "s"
    }`;
  } else if (forms.length > 0) {
    preview = forms.map((f) => f.title ?? "Google Form").join("; ");
  } else if (notes.length > 0) {
    preview = notes.join("; ");
  }

  return {
    submissionType,
    submissionPreview: preview,
    shortAnswerText: shortAnswer,
    driveFileIds,
    forms,
    notes,
  };
}

function classifyAttachment(
  att: SubmissionAttachment,
  driveFileIds: string[],
  forms: FormRef[],
  notes: string[],
  kinds: Set<SubmissionType>,
) {
  if (att.driveFile?.id) {
    driveFileIds.push(att.driveFile.id);
    // We don't yet know the mimeType — record as gdoc/pdf/image lazily
    // For classification purposes here, treat as gdoc (best-guess); refined later.
    kinds.add("gdoc");
    return;
  }
  const formUrl =
    att.form?.formUrl ??
    (att.link?.url && isFormUrl(att.link.url) ? att.link.url : undefined);
  if (formUrl) {
    forms.push({ url: formUrl, title: att.form?.title ?? att.link?.title });
    kinds.add("form");
    return;
  }
  if (att.link?.url) {
    notes.push(`link: ${att.link.title ?? att.link.url}`);
    return;
  }
  if (att.youTubeVideo) {
    notes.push(`youtube: ${att.youTubeVideo.title ?? att.youTubeVideo.id}`);
    return;
  }
  if (att.form) {
    notes.push(`form: ${att.form.title ?? "form attachment"}`);
    return;
  }
}
