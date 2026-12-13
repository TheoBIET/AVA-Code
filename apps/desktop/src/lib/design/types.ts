/** A screenshot the backend asks for (`ava://design-capture`); Task 3 reworks the request. */
export type CaptureRequest = { requestId: string; root: string; frameId: string; path: string | null; ratio: number };
