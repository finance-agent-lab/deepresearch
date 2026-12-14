import type { PdfSummary } from '@vane/pdf';

// parsePdf attaches the summary to its error when no page was readable.
export function failedPdfSummary(error: unknown) {
  return error instanceof Error && 'summary' in error
    ? (error.summary as PdfSummary | undefined)
    : undefined;
}

export function pdfVisionFailure(summary?: PdfSummary) {
  return summary?.vision?.find(({ status }) =>
    /^(http_|timeout|busy|unavailable|invalid_response|incomplete|callback_failed)/.test(
      status,
    ),
  )?.status;
}
