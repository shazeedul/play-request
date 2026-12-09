// Dynamic variables: `{{$guid}}`, `{{$randomEmail}}`... replaced with a fresh value each time a request is sent.
// shortcut: a core set with small built-in word lists, not Postman's full faker catalogue; an unknown {{$name}} stays as
// typed. Add a name by adding one line to GENERATORS.

const rand = (n: number) => crypto.getRandomValues(new Uint32Array(1))[0] % n; // 0..n-1
const pick = <T>(list: readonly T[]): T => list[rand(list.length)];
const hex = (digits: number) => Array.from({ length: digits }, () => rand(16).toString(16)).join("");
const alnum = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

function uuid(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; // version 4
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const FIRST = ["Ava", "Liam", "Noah", "Emma", "Olivia", "Mason", "Sofia", "Ethan", "Mia", "Lucas", "Amir", "Nadia", "Rahim", "Fatima", "Chen", "Yuki", "Ivan", "Elena", "Omar", "Zoe"];
const LAST = ["Smith", "Johnson", "Brown", "Garcia", "Miller", "Davis", "Khan", "Ahmed", "Rahman", "Chowdhury", "Nguyen", "Kim", "Silva", "Rossi", "Muller", "Novak", "Sato", "Ali", "Taylor", "Moore"];
const WORDS = ["river", "stone", "cloud", "forest", "signal", "market", "bridge", "garden", "anchor", "harbor", "pixel", "ember", "meadow", "copper", "lantern", "summit", "violet", "thunder", "canvas", "orbit"];
const LOREM = ["lorem", "ipsum", "dolor", "sit", "amet", "consectetur", "adipiscing", "elit", "sed", "do", "eiusmod", "tempor", "incididunt", "ut", "labore", "et", "dolore", "magna", "aliqua", "enim"];
const CITIES = ["Dhaka", "London", "Berlin", "Tokyo", "Toronto", "Lisbon", "Nairobi", "Sydney", "Austin", "Oslo", "Madrid", "Seoul", "Cairo", "Lima", "Prague"];
const COUNTRIES = ["Bangladesh", "United Kingdom", "Germany", "Japan", "Canada", "Portugal", "Kenya", "Australia", "United States", "Norway", "Spain", "South Korea", "Egypt", "Peru", "Czechia"];
const COUNTRY_CODES = ["BD", "GB", "DE", "JP", "CA", "PT", "KE", "AU", "US", "NO", "ES", "KR", "EG", "PE", "CZ"];
const STREETS = ["Maple", "Oak", "Cedar", "Pine", "Elm", "Lake", "Hill", "Park", "River", "Sunset"];
const COLORS = ["red", "green", "blue", "yellow", "orange", "purple", "black", "white", "teal", "pink"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const SUFFIXES = ["com", "net", "org", "io", "info", "biz"];
const JOBS = ["Developer", "Designer", "Product Manager", "Data Analyst", "QA Engineer", "Support Specialist", "Account Executive", "Consultant"];
const CURRENCIES = ["USD", "EUR", "GBP", "JPY", "BDT", "CAD", "AUD"];

const words = (n: number) => Array.from({ length: n }, () => pick(WORDS)).join(" ");
const lorem = (n: number) => Array.from({ length: n }, () => pick(LOREM)).join(" ");
const sentence = () => cap(lorem(6 + rand(6))) + ".";
const domainWord = () => pick(WORDS);
const domain = () => `${domainWord()}.${pick(SUFFIXES)}`;
const userName = () => `${pick(FIRST)}_${pick(LAST)}${rand(100)}`;
const iso = (ms: number) => new Date(ms).toISOString();
const DAY = 86_400_000;

const GENERATORS: Record<string, () => string> = {
  // ids and time
  $guid: uuid,
  $randomUUID: uuid,
  $timestamp: () => String(Math.floor(Date.now() / 1000)),
  $isoTimestamp: () => iso(Date.now()),
  // numbers and text
  $randomInt: () => String(rand(1001)),
  $randomPrice: () => (rand(100001) / 100).toFixed(2),
  $randomAlphaNumeric: () => alnum[rand(alnum.length)],
  $randomBoolean: () => String(rand(2) === 1),
  $randomPassword: () => Array.from({ length: 15 }, () => alnum[rand(alnum.length)]).join(""),
  $randomSemver: () => `${rand(10)}.${rand(20)}.${rand(30)}`,
  $randomColor: () => pick(COLORS),
  $randomHexColor: () => "#" + hex(6),
  $randomWord: () => pick(WORDS),
  $randomWords: () => words(2 + rand(3)),
  $randomLoremWord: () => pick(LOREM),
  $randomLoremWords: () => lorem(3 + rand(3)),
  $randomLoremSentence: sentence,
  $randomLoremParagraph: () => Array.from({ length: 3 }, sentence).join(" "),
  // network
  $randomIP: () => Array.from({ length: 4 }, () => rand(256)).join("."),
  $randomIPV6: () => Array.from({ length: 8 }, () => hex(4)).join(":"),
  $randomMACAddress: () => Array.from({ length: 6 }, () => hex(2)).join(":"),
  $randomProtocol: () => pick(["http", "https"]),
  $randomDomainWord: domainWord,
  $randomDomainSuffix: () => pick(SUFFIXES),
  $randomDomainName: domain,
  $randomUrl: () => `https://${domain()}`,
  $randomUserName: userName,
  $randomEmail: () => `${userName()}@${domain()}`.toLowerCase(),
  $randomExampleEmail: () => `${userName()}@example.${pick(["com", "net", "org"])}`.toLowerCase(),
  // people and business
  $randomFirstName: () => pick(FIRST),
  $randomLastName: () => pick(LAST),
  $randomFullName: () => `${pick(FIRST)} ${pick(LAST)}`,
  $randomNamePrefix: () => pick(["Mr", "Mrs", "Ms", "Miss", "Dr"]),
  $randomNameSuffix: () => pick(["Jr.", "Sr.", "II", "III", "MD", "PhD"]),
  $randomJobTitle: () => pick(JOBS),
  $randomCompanyName: () => `${pick(LAST)} ${pick(["LLC", "Inc", "Group", "Ltd", "& Sons"])}`,
  $randomPhoneNumber: () => `${100 + rand(900)}-${100 + rand(900)}-${1000 + rand(9000)}`,
  $randomCurrencyCode: () => pick(CURRENCIES),
  // places
  $randomCity: () => pick(CITIES),
  $randomCountry: () => pick(COUNTRIES),
  $randomCountryCode: () => pick(COUNTRY_CODES),
  $randomStreetName: () => `${pick(STREETS)} ${pick(["Street", "Avenue", "Road", "Lane"])}`,
  $randomStreetAddress: () => `${1 + rand(9999)} ${pick(STREETS)} ${pick(["Street", "Avenue", "Road", "Lane"])}`,
  $randomLatitude: () => (rand(1_800_001) / 10_000 - 90).toFixed(4),
  $randomLongitude: () => (rand(3_600_001) / 10_000 - 180).toFixed(4),
  // dates
  $randomDatePast: () => iso(Date.now() - (1 + rand(365)) * DAY),
  $randomDateFuture: () => iso(Date.now() + (1 + rand(365)) * DAY),
  $randomDateRecent: () => iso(Date.now() - rand(DAY)),
  $randomMonth: () => pick(MONTHS),
  $randomWeekday: () => pick(WEEKDAYS),
};

export const DYNAMIC_NAMES = Object.keys(GENERATORS);

/** A fresh value for a dynamic variable name like "$guid", or undefined if there is no such variable. */
export function dynamicValue(name: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(GENERATORS, name) ? GENERATORS[name]() : undefined;
}

/** `{{$name}}` replaced everywhere in the text, each occurrence with its own value; unknown names stay as typed. */
export const fillDynamic = (text: string): string => text.replace(/\{\{(\$[A-Za-z]+)\}\}/g, (m, name: string) => dynamicValue(name) ?? m);

/** `fillDynamic` on every string inside a value made of objects, arrays and strings (a request, its auth, ...). */
export function fillAll<T>(value: T): T {
  if (typeof value === "string") return fillDynamic(value) as T;
  if (Array.isArray(value)) return value.map(fillAll) as T;
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillAll(v)])) as T;
  return value;
}
