// The ways a request body can be sent. `body` holds the text the editor shows; what goes on the wire depends on the type.
// That is decided twice, in `prepareRequest` (src/request.ts) and in `build` (src-tauri/src/http.rs), which must agree.

export type BodyType = "none" | "json" | "text" | "xml" | "html" | "javascript" | "urlencoded" | "formdata" | "binary" | "graphql";

export const BODY_TYPES: { value: BodyType; label: string }[] = [
  { value: "none", label: "none" },
  { value: "json", label: "JSON" },
  { value: "text", label: "Text" },
  { value: "xml", label: "XML" },
  { value: "html", label: "HTML" },
  { value: "javascript", label: "JavaScript" },
  { value: "graphql", label: "GraphQL" },
  { value: "urlencoded", label: "Form (urlencoded)" },
  { value: "formdata", label: "Form (multipart)" },
  { value: "binary", label: "Binary file" },
];

export const isBodyType = (v: string): v is BodyType => BODY_TYPES.some((t) => t.value === v);

/** A form body is `name: value` lines, one field each (`//` skips a line), sent encoded as a form. */
export const isFormType = (t: string) => t === "urlencoded" || t === "formdata";

/** The Content-Type a body gets unless one is typed. (A multipart body always sets its own, which carries the boundary.) */
export function defaultContentType(bodyType: string): string {
  switch (bodyType) {
    case "json": return "application/json";
    case "xml": return "application/xml";
    case "html": return "text/html";
    case "javascript": return "application/javascript";
    case "urlencoded": return "application/x-www-form-urlencoded";
    case "binary": return "application/octet-stream";
    default: return "text/plain";
  }
}
