// Production bundles default to off during the academic demonstration.
export const OCR_ENABLED = import.meta.env.VITE_BILLIE_OCR_ENABLED === undefined
  ? import.meta.env.DEV
  : import.meta.env.VITE_BILLIE_OCR_ENABLED === "1";
