/** A request exactly as it would be sent: what `prepare_request` in http.rs returns. */
export type Prepared = { method: string; url: string; headers: [string, string][]; body: string | null };

export type Lang = "curl" | "fetch" | "axios" | "python" | "go" | "java" | "csharp";
export const LANGS: [Lang, string][] = [
  ["curl", "cURL"],
  ["fetch", "JavaScript (fetch)"],
  ["axios", "JavaScript (axios)"],
  ["python", "Python (requests)"],
  ["go", "Go (net/http)"],
  ["java", "Java (HttpClient)"],
  ["csharp", "C# (HttpClient)"],
];

// A double-quoted string literal that is valid in JavaScript, Python, Go, Java and C#. The line/paragraph separators
// are escaped because C# does not allow them raw inside a literal.
const SEPARATORS = new RegExp(`[${String.fromCharCode(0x2028, 0x2029, 0x85)}]`, "g");
const q = (s: string) => JSON.stringify(s).replace(SEPARATORS, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const hasBody = (p: Prepared): p is Prepared & { body: string } => p.body !== null;

function curl(p: Prepared): string {
  const lines = [p.method === "HEAD" ? "curl --head" : p.method === "GET" && !hasBody(p) ? "curl" : `curl --request ${p.method}`];
  lines.push(`--url ${sh(p.url)}`, ...p.headers.map(([k, v]) => `--header ${sh(`${k}: ${v}`)}`));
  if (hasBody(p)) lines.push(`--data-raw ${sh(p.body)}`);
  return lines.join(" \\\n  ");
}

// shortcut: duplicate header names collapse in the object-style snippets (fetch, axios, Python); the others add each one.
const headerObject = (pad: string, p: Prepared) =>
  p.headers.length ? [`${pad}headers: {`, ...p.headers.map(([k, v]) => `${pad}  ${q(k)}: ${q(v)},`), `${pad}},`] : [];

function fetchJs(p: Prepared): string {
  return [
    `fetch(${q(p.url)}, {`,
    `  method: ${q(p.method)},`,
    ...headerObject("  ", p),
    ...(hasBody(p) ? [`  body: ${q(p.body)},`] : []),
    "})",
    "  .then(async (res) => console.log(res.status, await res.text()))",
    "  .catch(console.error);",
  ].join("\n");
}

function axiosJs(p: Prepared): string {
  return [
    'const axios = require("axios");',
    "",
    "axios({",
    `  method: ${q(p.method.toLowerCase())},`,
    `  url: ${q(p.url)},`,
    ...headerObject("  ", p),
    ...(hasBody(p) ? [`  data: ${q(p.body)},`] : []),
    "})",
    "  .then((res) => console.log(res.status, res.data))",
    "  .catch((err) => console.error(err.message));",
  ].join("\n");
}

function python(p: Prepared): string {
  return [
    "import requests",
    "",
    "response = requests.request(",
    `    ${q(p.method)},`,
    `    ${q(p.url)},`,
    ...(p.headers.length ? ["    headers={", ...p.headers.map(([k, v]) => `        ${q(k)}: ${q(v)},`), "    },"] : []),
    ...(hasBody(p) ? [`    data=${q(p.body)}.encode("utf-8"),`] : []),
    ")",
    "print(response.status_code, response.text)",
  ].join("\n");
}

function go(p: Prepared): string {
  return [
    "package main",
    "",
    "import (",
    '\t"fmt"',
    '\t"io"',
    '\t"net/http"',
    ...(hasBody(p) ? ['\t"strings"'] : []),
    ")",
    "",
    "func main() {",
    `\treq, err := http.NewRequest(${q(p.method)}, ${q(p.url)}, ${hasBody(p) ? `strings.NewReader(${q(p.body)})` : "nil"})`,
    "\tif err != nil {",
    "\t\tpanic(err)",
    "\t}",
    ...p.headers.map(([k, v]) => `\treq.Header.Add(${q(k)}, ${q(v)})`),
    "",
    "\tres, err := http.DefaultClient.Do(req)",
    "\tif err != nil {",
    "\t\tpanic(err)",
    "\t}",
    "\tdefer res.Body.Close()",
    "\tout, err := io.ReadAll(res.Body)",
    "\tif err != nil {",
    "\t\tpanic(err)",
    "\t}",
    "\tfmt.Println(res.Status, string(out))",
    "}",
  ].join("\n");
}

function java(p: Prepared): string {
  const publisher = hasBody(p) ? `HttpRequest.BodyPublishers.ofString(${q(p.body)})` : "HttpRequest.BodyPublishers.noBody()";
  return [
    "import java.net.URI;",
    "import java.net.http.HttpClient;",
    "import java.net.http.HttpRequest;",
    "import java.net.http.HttpResponse;",
    "",
    "public class Main {",
    "    public static void main(String[] args) throws Exception {",
    "        HttpRequest request = HttpRequest.newBuilder()",
    `                .uri(URI.create(${q(p.url)}))`,
    ...p.headers.map(([k, v]) => `                .header(${q(k)}, ${q(v)})`),
    `                .method(${q(p.method)}, ${publisher})`,
    "                .build();",
    "        HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());",
    '        System.out.println(response.statusCode() + " " + response.body());',
    "    }",
    "}",
  ].join("\n");
}

function csharp(p: Prepared): string {
  // Content-Type belongs to the body in .NET: adding it as a request header silently does nothing.
  const isType = ([k]: [string, string]) => k.toLowerCase() === "content-type";
  const type = hasBody(p) ? p.headers.find(isType) : undefined;
  const headers = p.headers.filter((h) => !isType(h));
  return [
    "using System;",
    "using System.Net.Http;",
    ...(type ? ["using System.Net.Http.Headers;"] : []),
    ...(hasBody(p) ? ["using System.Text;"] : []),
    "",
    "var client = new HttpClient();",
    `var request = new HttpRequestMessage(new HttpMethod(${q(p.method)}), ${q(p.url)});`,
    ...headers.map(([k, v]) => `request.Headers.TryAddWithoutValidation(${q(k)}, ${q(v)});`),
    ...(hasBody(p) ? [`request.Content = new StringContent(${q(p.body)}, Encoding.UTF8);`] : []),
    ...(type ? [`request.Content!.Headers.ContentType = MediaTypeHeaderValue.Parse(${q(type[1])});`] : []),
    "var response = await client.SendAsync(request);",
    'Console.WriteLine($"{(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");',
  ].join("\n");
}

const GENERATORS: Record<Lang, (p: Prepared) => string> = { curl, fetch: fetchJs, axios: axiosJs, python, go, java, csharp };
export const generate = (lang: Lang, p: Prepared): string => GENERATORS[lang](p);
