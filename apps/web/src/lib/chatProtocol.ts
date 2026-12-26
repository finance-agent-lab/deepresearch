// Opt in per HTTP connection. Clients without this header still receive
// standard JSON Patch replacements, including on parallel connections.
export const textDeltaHeader = 'X-Vane-Text-Deltas';
export const chatStreamHeaders = { [textDeltaHeader]: '1' } as const;

export type TextAppend = {
  type: 'appendText';
  blockId: string;
  /** JavaScript string length (UTF-16 units), not encoded HTTP bytes. */
  offset: number;
  data: string;
};
