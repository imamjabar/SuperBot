import {
  fileAttachmentFromFile,
  handoffAttachmentImagePreview,
  imageAttachmentFromFile,
  optimisticFileAttachment,
  optimisticImageAttachment,
  releaseAttachmentImagePreview,
  type Attachment,
  type FileAttachment,
  type ImageAttachment,
} from "./composer-attachments";
import {
  appendDraftAttachments,
  changeDraftAttachmentPending,
  replaceDraftAttachment,
} from "./drafts";
import {
  forgetUploadFile,
  getUploadFile,
  rememberUploadFile,
} from "./upload-progress";

export async function uploadComposerImage(
  draftId: string,
  file: File,
  existing?: ImageAttachment,
): Promise<Attachment | null> {
  const startedAt = Date.now();
  const optimistic: ImageAttachment | null = existing
    ? {
        ...existing,
        uploading: true,
        uploadStartedAt: startedAt,
        uploadProgress: 0,
        uploadError: undefined,
      }
    : optimisticImageAttachment(file);
  if (!optimistic) return null;

  rememberUploadFile(optimistic.id, file);
  if (existing) replaceDraftAttachment(draftId, optimistic.id, optimistic);
  else appendDraftAttachments(draftId, [optimistic]);

  let lastReported = 0;
  try {
    const completed = await imageAttachmentFromFile(file, optimistic, {
      onProgress: (percent) => {
        if (percent === lastReported) return;
        lastReported = percent;
        replaceDraftAttachment(draftId, optimistic.id, {
          ...optimistic,
          uploadProgress: percent,
        });
      },
    });
    forgetUploadFile(optimistic.id);
    if (!completed) {
      replaceDraftAttachment(draftId, optimistic.id, null);
      releaseAttachmentImagePreview(optimistic);
      return null;
    }
    handoffAttachmentImagePreview(completed.path, completed.previewUrl);
    if (!replaceDraftAttachment(draftId, optimistic.id, completed)) {
      releaseAttachmentImagePreview(completed);
    }
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Upload failed";
    replaceDraftAttachment(draftId, optimistic.id, {
      ...optimistic,
      uploading: false,
      uploadProgress: undefined,
      uploadError: message,
    });
    return null;
  }
}

export async function uploadComposerFile(
  draftId: string,
  file: File,
  existing?: FileAttachment,
): Promise<FileAttachment | null> {
  const startedAt = Date.now();
  const optimistic: FileAttachment | null = existing
    ? {
        ...existing,
        uploading: true,
        uploadStartedAt: startedAt,
        uploadProgress: 0,
        uploadError: undefined,
      }
    : optimisticFileAttachment(file);
  if (!optimistic) return null;

  rememberUploadFile(optimistic.id, file);
  if (existing) replaceDraftAttachment(draftId, optimistic.id, optimistic);
  else appendDraftAttachments(draftId, [optimistic]);

  let lastReported = 0;
  try {
    const completed = await fileAttachmentFromFile(file, optimistic, {
      onProgress: (percent) => {
        if (percent === lastReported) return;
        lastReported = percent;
        replaceDraftAttachment(draftId, optimistic.id, {
          ...optimistic,
          uploadProgress: percent,
        });
      },
    });
    forgetUploadFile(optimistic.id);
    if (!completed) {
      replaceDraftAttachment(draftId, optimistic.id, null);
      return null;
    }
    replaceDraftAttachment(draftId, optimistic.id, completed);
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Upload failed";
    replaceDraftAttachment(draftId, optimistic.id, {
      ...optimistic,
      uploading: false,
      uploadProgress: undefined,
      uploadError: message,
    });
    return null;
  }
}

export async function retryComposerAttachmentUpload(
  draftId: string,
  attachment: Attachment,
): Promise<void> {
  if (attachment.kind !== "image" && attachment.kind !== "file") return;
  const file = getUploadFile(attachment.id);
  if (!file) return;
  changeDraftAttachmentPending(draftId, true);
  try {
    if (attachment.kind === "image") {
      await uploadComposerImage(draftId, file, attachment);
    } else {
      await uploadComposerFile(draftId, file, attachment);
    }
  } finally {
    changeDraftAttachmentPending(draftId, false);
  }
}

export function hasBlockedAttachmentUpload(attachments: readonly Attachment[]): boolean {
  return attachments.some(
    (attachment) =>
      (attachment.kind === "image" || attachment.kind === "file") &&
      (attachment.uploading === true || Boolean(attachment.uploadError)),
  );
}
