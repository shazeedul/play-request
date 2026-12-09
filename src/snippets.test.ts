import { test } from "node:test";
import assert from "node:assert/strict";
import { generate, LANGS, type Prepared } from "./snippets.ts";
import { parseCurl } from "./curl.ts";

const simple: Prepared = {
  method: "POST",
  url: "https://api.example.com/users?x=1",
  headers: [["Content-Type", "application/json"], ["Authorization", "Bearer abc"]],
  body: '{"name":"Ann"}',
};
const lines = (...l: string[]) => l.join("\n");

test("exact output for every language", () => {
  assert.equal(generate("curl", simple), String.raw`curl --request POST \
  --url 'https://api.example.com/users?x=1' \
  --header 'Content-Type: application/json' \
  --header 'Authorization: Bearer abc' \
  --data-raw '{"name":"Ann"}'`);

  assert.equal(generate("fetch", simple), String.raw`fetch("https://api.example.com/users?x=1", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "Authorization": "Bearer abc",
  },
  body: "{\"name\":\"Ann\"}",
})
  .then(async (res) => console.log(res.status, await res.text()))
  .catch(console.error);`);

  assert.equal(generate("axios", simple), String.raw`const axios = require("axios");

axios({
  method: "post",
  url: "https://api.example.com/users?x=1",
  headers: {
    "Content-Type": "application/json",
    "Authorization": "Bearer abc",
  },
  data: "{\"name\":\"Ann\"}",
})
  .then((res) => console.log(res.status, res.data))
  .catch((err) => console.error(err.message));`);

  assert.equal(generate("python", simple), String.raw`import requests

response = requests.request(
    "POST",
    "https://api.example.com/users?x=1",
    headers={
        "Content-Type": "application/json",
        "Authorization": "Bearer abc",
    },
    data="{\"name\":\"Ann\"}".encode("utf-8"),
)
print(response.status_code, response.text)`);

  assert.equal(generate("go", simple), String.raw`package main

import (
	"fmt"
	"io"
	"net/http"
	"strings"
)

func main() {
	req, err := http.NewRequest("POST", "https://api.example.com/users?x=1", strings.NewReader("{\"name\":\"Ann\"}"))
	if err != nil {
		panic(err)
	}
	req.Header.Add("Content-Type", "application/json")
	req.Header.Add("Authorization", "Bearer abc")

	res, err := http.DefaultClient.Do(req)
	if err != nil {
		panic(err)
	}
	defer res.Body.Close()
	out, err := io.ReadAll(res.Body)
	if err != nil {
		panic(err)
	}
	fmt.Println(res.Status, string(out))
}`);

  assert.equal(generate("java", simple), String.raw`import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;

public class Main {
    public static void main(String[] args) throws Exception {
        HttpRequest request = HttpRequest.newBuilder()
                .uri(URI.create("https://api.example.com/users?x=1"))
                .header("Content-Type", "application/json")
                .header("Authorization", "Bearer abc")
                .method("POST", HttpRequest.BodyPublishers.ofString("{\"name\":\"Ann\"}"))
                .build();
        HttpResponse<String> response = HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
        System.out.println(response.statusCode() + " " + response.body());
    }
}`);

  assert.equal(generate("csharp", simple), String.raw`using System;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;

var client = new HttpClient();
var request = new HttpRequestMessage(new HttpMethod("POST"), "https://api.example.com/users?x=1");
request.Headers.TryAddWithoutValidation("Authorization", "Bearer abc");
request.Content = new StringContent("{\"name\":\"Ann\"}", Encoding.UTF8);
request.Content!.Headers.ContentType = MediaTypeHeaderValue.Parse("application/json");
var response = await client.SendAsync(request);
Console.WriteLine($"{(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");`);

  assert.deepEqual(LANGS.map(([id]) => id), ["curl", "fetch", "axios", "python", "go", "java", "csharp"]);
});

// Everything that is awkward in at least one language's string syntax.
const LS = String.fromCharCode(0x2028);
const nasty = `say "hi" it's a\\path\nline2\ttab $HOME \`x\` %s é 😀 ${LS} {{v}} \\n`;
const tricky: Prepared = {
  method: "PUT",
  url: "https://x.io/a%20b?q=1&r=%7B",
  headers: [["Content-Type", "text/plain"], ["X-Weird", `a"b'c\\d`]],
  body: nasty,
};

test("cURL output is read back by the cURL importer unchanged", () => {
  const { request, notes } = parseCurl(generate("curl", tricky));
  assert.deepEqual([request.method, request.url, request.body], ["PUT", tricky.url, nasty]);
  assert.equal(request.headers, `Content-Type: text/plain\nX-Weird: a"b'c\\d`);
  assert.deepEqual(notes, []);
});

test("JavaScript snippets run and pass exactly the request they were made from", () => {
  const calls: unknown[][] = [];
  const quiet = { log() {}, error() {} };
  const done = Promise.resolve({ status: 200, text: async () => "", data: "" });

  new Function("fetch", "console", generate("fetch", tricky))((...a: unknown[]) => (calls.push(a), done), quiet);
  const headers = { "Content-Type": "text/plain", "X-Weird": `a"b'c\\d` };
  assert.deepEqual(calls[0], [tricky.url, { method: "PUT", headers, body: nasty }]);

  calls.length = 0;
  new Function("require", "console", generate("axios", tricky))(() => (cfg: unknown) => (calls.push([cfg]), done), quiet);
  assert.deepEqual(calls[0], [{ method: "put", url: tricky.url, headers, data: nasty }]);
});

test("string literals in Python, Go, Java and C# carry the body safely", () => {
  const literal = JSON.stringify(nasty).replace(LS, "\\u2028");
  for (const lang of ["python", "go", "java", "csharp"] as const) {
    const code = generate(lang, tricky);
    assert.ok(code.includes(literal), `${lang} should contain ${literal}`);
    assert.ok(!code.includes(LS), `${lang} must not contain a raw line separator`);
    assert.ok(code.includes(JSON.stringify(`a"b'c\\d`)), `${lang} header value`);
  }
});

test("no body, no headers, HEAD and GET-with-body", () => {
  const get: Prepared = { method: "GET", url: "https://x.io/", headers: [], body: null };
  assert.equal(generate("curl", get), "curl \\\n  --url 'https://x.io/'");
  assert.ok(generate("curl", { ...get, method: "HEAD" }).startsWith("curl --head \\\n"));
  assert.ok(generate("curl", { ...get, body: "x" }).startsWith("curl --request GET \\\n"));

  assert.ok(!generate("fetch", get).includes("headers") && !generate("fetch", get).includes("body"));
  assert.ok(!generate("axios", get).includes("data:") && generate("axios", get).includes('method: "get"'));
  assert.ok(!generate("python", get).includes("headers=") && !generate("python", get).includes("data="));
  assert.ok(generate("go", get).includes(', nil)') && !generate("go", get).includes("strings"));
  assert.ok(generate("java", get).includes("BodyPublishers.noBody()"));
  // .NET can only send Content-Type together with content, so without a body it is left out rather than silently ignored.
  assert.equal(
    generate("csharp", { ...get, headers: [["Content-Type", "text/plain"]] }),
    lines(
      "using System;",
      "using System.Net.Http;",
      "",
      "var client = new HttpClient();",
      'var request = new HttpRequestMessage(new HttpMethod("GET"), "https://x.io/");',
      "var response = await client.SendAsync(request);",
      'Console.WriteLine($"{(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");',
    ),
  );
});
