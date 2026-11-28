import type { ChangeEvent, RefObject } from "react";

export function ComposerFileInputs({
  fileInput,
  photosInput,
  cameraInput,
  onPickFiles,
}: {
  fileInput: RefObject<HTMLInputElement | null>;
  photosInput: RefObject<HTMLInputElement | null>;
  cameraInput: RefObject<HTMLInputElement | null>;
  onPickFiles: (files: FileList | null) => void;
}) {
  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    onPickFiles(event.target.files);
    // Reset so picking the same file again still fires onChange.
    event.target.value = "";
  };
  return (
    <>
      <input ref={fileInput} type="file" multiple className="hidden" onChange={handleChange} />
      <input ref={photosInput} type="file" accept="image/*" multiple className="hidden" onChange={handleChange} />
      <input ref={cameraInput} type="file" accept="image/*" capture="environment" className="hidden" onChange={handleChange} />
    </>
  );
}
