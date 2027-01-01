/**
 * Regression tests for the knowledge graph and for retrieval: npm run test:graph
 *
 * What the graph and the community reports know must survive a deleted document,
 * a second run, an LLM that fails, a Neo4j that goes away and a build cut short.
 * Nor may an LLM that agrees to everything merge two departments or put a figure
 * into a report that the cited passage does not contain. A search must see what
 * was edited a moment ago, and only what the asker may read.
 *
 * Runs the real pipeline on empty throw-away databases; .env is not read:
 *   docker compose -f docker-compose.test.yml up -d --wait
 *   npm run test:graph
 *   docker compose -f docker-compose.test.yml down -v
 *
 * The LLM is scripted (see `answer`), so no quota is used and every run is the same.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { format } from "node:util";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { asc, desc, eq, gte, sql } from "drizzle-orm";
import neo4j from "neo4j-driver";
import postgres from "postgres";
import { allowedPairs, compatibleParts, mergePairs, whyDifferent } from "../src/lib/graph/merge-groups";
import { figuresIn, versionWords, whyRejected, withoutUnsupported } from "../src/lib/graph/report-evidence";
import { firstToAnswer } from "../src/lib/llm/limit";
import { splitTables } from "../src/lib/markdown-tables";
import { Bm25Index } from "../src/lib/rag/bm25";
import { normalizeCitations } from "../src/lib/rag/citation-marks";
import { asksForSeveral, asksInSteps, documentsMeant, forPlacesAsked, namesOfDocuments, partsMeant, spellOut } from "../src/lib/rag/question";
import { orderByGrade, passagesToKeep } from "../src/lib/rag/rerank";
import { isExpected, states } from "./expected";

const NEO4J_URI = process.env.TEST_NEO4J_URI ?? "bolt://127.0.0.1:17687";
const NEO4J_PASSWORD = process.env.TEST_NEO4J_PASSWORD ?? "test-password";
const POSTGRES_URL = process.env.TEST_POSTGRES_URL ?? "postgres://postgres:postgres@127.0.0.1:15432/postgres";

// The app reports every failure provoked here; its output is shown only if a test fails.
const print = console.log;
const appOutput: string[] = [];
console.log = console.warn = console.error = (...args: unknown[]) => void appOutput.push(format(...args));

let failures = 0;
async function test(name: string, run: () => unknown) {
  appOutput.length = 0;
  try {
    await run();
    print(`✓ ${name}`);
  } catch (error) {
    failures += 1;
    print(`✗ ${name}\n${format(error)}\n--- app output ---\n${appOutput.join("\n")}\n`);
  }
}

/* ------------------------------------------------------------------ */
/* Stand-ins: a scripted LLM and a Neo4j connection that can be cut     */
/* ------------------------------------------------------------------ */

type ReportedDocument = { title: string; passages: { label: string; text: string }[] };
type ReportedFinding = { summary: string; explanation: string; passages: string[] };
const nothing: (prompt: string) => boolean = () => false;
const oneEach = (docs: ReportedDocument[]): ReportedFinding[] =>
  docs.map(({ title, passages }) => ({ summary: `Nội dung của ${title}`, explanation: "Giải thích", passages: passages.map((p) => p.label) }));
const llm = { refuses: nothing, findings: oneEach, summary: "Tóm tắt", vectors: true, extractions: 0, reports: 0, confirmations: 0, embedded: [] as string[] };
const isReport = (prompt: string) => prompt.includes("BÁO CÁO CỘNG ĐỒNG");
const isConfirmation = (prompt: string) => prompt.startsWith("Danh sách cặp tên thực thể");

/** In the test documents [[name]] is an entity and {{subject|attribute|value}} a stated fact. */
function extraction(text: string) {
  const labels = [...new Set([...text.matchAll(/\[\[(.+?)\]\]/g)].map((m) => m[1]))];
  return {
    entities: labels.map((label) => ({ label, type: label.startsWith("Hội đồng") ? "ORG" : "CONCEPT", description: `${label} là gì` })),
    relations: labels.slice(1).map((to, i) => ({ from: labels[i], to, predicate: "liên quan", strength: 8 })),
    facts: [...text.matchAll(/\{\{(.+?)\|(.+?)\|(.+?)\}\}/g)].map(([, subject, attribute, value]) => ({ subject, attribute, value })),
  };
}

function answer(prompt: string) {
  if (isReport(prompt)) {
    llm.reports += 1;
    const lines = [...prompt.matchAll(/^\[(P\d+)\] \((.+?)\) (.+)$/gm)].map(([, label, title, text]) => ({ label, title, text }));
    const docs = [...new Set(lines.map((line) => line.title))].map((title) => ({ title, passages: lines.filter((line) => line.title === title) }));
    const [, concept] = /Thực thể:\n- (.+?) \(/.exec(prompt) ?? [];
    return {
      title: `Cộng đồng của ${docs.map(({ title }) => title).join(" + ")}`,
      summary: llm.summary,
      rating: 5,
      findings: llm.findings(docs),
      entities: [{ name: concept, description: `Mô tả tổng hợp số ${llm.reports}` }],
    };
  }
  if (prompt.startsWith("Mỗi cặp")) {
    return {
      results: [...prompt.matchAll(/^#(\d+)$/gm)].map(([, i]) => ({ i: Number(i), same_scope: true, conflict: true, reason: "Khác nhau" })),
    };
  }
  if (isConfirmation(prompt)) {
    llm.confirmations += 1;
    return { same: [...prompt.matchAll(/^(\d+)\. "/gm)].map(([, n]) => Number(n)) };
  }
  llm.extractions += 1;
  const chunks = [...prompt.matchAll(/<chunk i="(\d+)">\n([\s\S]*?)\n<\/chunk>/g)];
  if (chunks.length) return { chunks: chunks.map(([, i, text]) => ({ i: Number(i), ...extraction(text) })) };
  return extraction(prompt.slice(prompt.indexOf("Chunk:")));
}

async function startLlm() {
  const server = createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part as Buffer);
    const { input, messages } = JSON.parse(Buffer.concat(parts).toString("utf8")) as {
      input?: string[];
      messages: { content: string }[];
    };
    const send = (status: number, data: unknown) =>
      response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
    if (input) {
      if (!llm.vectors) return send(401, { error: "no embedding quota" });
      llm.embedded.push(...input);
      const embedding = (text: string) => [...createHash("sha256").update(text).digest()].map((byte) => byte / 128 - 1);
      return send(200, { data: input.map((text, index) => ({ index, embedding: embedding(text) })) });
    }
    const prompt = messages[0].content;
    if (llm.refuses(prompt)) return send(401, { error: "invalid API key" });
    return send(200, { choices: [{ message: { content: JSON.stringify(answer(prompt)) } }] });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

const connection = { up: true, sockets: new Set<net.Socket>() };
function setNeo4j(up: boolean) {
  connection.up = up;
  if (!up) connection.sockets.forEach((socket) => socket.destroy());
}

async function startNeo4jProxy() {
  const target = new URL(NEO4J_URI);
  const server = net.createServer((client) => {
    if (!connection.up) return void client.destroy();
    const upstream = net.connect(Number(target.port || 7687), target.hostname);
    for (const [socket, other] of [[client, upstream], [upstream, client]]) {
      connection.sockets.add(socket);
      socket.on("error", () => undefined);
      socket.on("close", () => {
        connection.sockets.delete(socket);
        other.destroy();
      });
      socket.pipe(other);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

/* ------------------------------------------------------------------ */
/* Test documents                                                      */
/* ------------------------------------------------------------------ */

const TOPICS = ["Khen thưởng", "Nghỉ phép", "Mật khẩu", "Mua sắm", "Đào tạo", "Kho vận"];

/** Two articles, two chunks. Topics share no concept, so each becomes one community. */
function documentText(topic: string, extra = "") {
  const article = (heading: string, about: string[], more = "") =>
    `## ${heading}\n\nĐiều này quy định về ${about.map((name) => `[[${name} ${topic}]]`).join(", ")}. ${more} Các đơn vị liên quan có trách nhiệm phối hợp thực hiện, lưu hồ sơ đầy đủ và báo cáo kết quả đúng thời hạn.`;
  return `${article("Điều 1. Phạm vi", ["Quỹ", "Hội đồng", "Quy trình"])}\n\n${article("Điều 2. Trách nhiệm", ["Hội đồng", "Hồ sơ", "Biểu mẫu"], extra)}\n`;
}

const bonus = (months: number) => `{{thưởng Tết|mức tối thiểu|${months} tháng lương}}`;

/* ------------------------------------------------------------------ */

/** What a build of 28/12/2026 made of 273 names, all confirmed by the LLM: concept <- names folded into it. */
const OLD_MERGES: Record<string, string[]> = {
  "báo cáo phân tích nguyên nhân sự cố": ["báo cáo phân tích nguyên nhân", "báo cáo tai nạn", "báo cáo tiến độ", "báo cáo tổng hợp"],
  "bảo hiểm sức khỏe": ["du lịch", "hiếu hỉ", "lương"],
  "bộ phận kiểm soát nội bộ": ["cntt"],
  "chi nhánh tp. hồ chí minh": ["chi nhánh hà nội", "chi nhánh đà nẵng", "chính sách chăm sóc khách hàng – chi nhánh hà nội", "chính sách chăm sóc khách hàng – chi nhánh tp. hồ chí minh"],
  "chiến lược graph": ["ép chiến lược graph"],
  "chiến lược hybrid": ["ép chiến lược hybrid"],
  "chính sách bảo vệ dữ liệu": ["chính sách bảo mật thông tin"],
  "chỉ vector (baseline)": ["chiến lược vector"],
  "công ty cổ phần công nghệ an phát": ["an phát logistics", "an phát software", "công nghệ an phát", "công ty"],
  "cổng thông tin nội bộ": ["cổng hỗ trợ"],
  "docx lưu ký tự thoát markdown": ["docx"],
  gemini: ["gemini api"],
  "giám đốc": ["ban giám đốc", "ban giám đốc chi nhánh"],
  "giám đốc chi nhánh đà nẵng": ["ban giám đốc chi nhánh đà nẵng", "giám đốc chi nhánh hà nội", "giám đốc chi nhánh tp. hồ chí minh"],
  "gói mua sắm": ["hồ sơ mua sắm", "đề nghị mua sắm"],
  "hybrid rag": ["kiến trúc truy hồi lai có tự động chọn chiến lược"],
  "hệ thống quản trị nhân sự": [
    "hệ thống", "hệ thống bảo mật", "hệ thống kiểm tra upload", "hệ thống lưu trữ tài liệu nội bộ", "hệ thống lưu vết", "hệ thống phần mềm",
    "hệ thống truy hồi", "hệ thống trọng yếu", "hệ thống văn bản điện tử", "hệ thống web nội bộ", "hệ thống xử lý tài liệu", "hệ thống đo lường",
  ],
  "khảo sát hài lòng": ["khảo sát mức độ hài lòng", "khảo sát mức độ hài lòng của khách hàng"],
  "máy chủ tệp": ["dev server"],
  neo4j: ["neo4j aura"],
  "nhà cung cấp": ["nhà cung cấp mới"],
  "nhân sự thuê ngoài": ["cộng tác viên và nhân sự thuê ngoài"],
  "nhật ký truy cập hệ thống": ["nhật ký hệ thống", "điều 5. nhật ký hệ thống"],
  "npm run db:rag-upgrade": ["npm run bench:pipeline", "npm run db:push", "npm run eval:rag -- --modes=...", "npm run test:permissions"],
  "nội quy lao động": ["nội quy lao động hiện hành", "nội quy lao động – ban hành năm 2024"],
  "ocr cho pdf scan": ["ocr pdf scan"],
  "phòng pháp chế": [
    "phòng chăm sóc khách hàng", "phòng công nghệ thông tin", "phòng hành chính – nhân sự", "phòng kinh doanh", "phòng kiểm soát nội bộ", "phòng kế toán", "phòng mua hàng",
  ],
  "pipeline rag": ["rerank bằng llm"],
  "quy chế nhân sự 2025 (cập nhật)": ["quy chế nhân sự 2024"],
  "quy trình phê duyệt hợp đồng – chi nhánh tp. hồ chí minh": [
    "quy chế lương thưởng – chi nhánh đà nẵng", "quy trình mua sắm – chi nhánh đà nẵng", "quy trình phê duyệt hợp đồng – chi nhánh hà nội",
    "quy trình phê duyệt hợp đồng – chi nhánh đà nẵng", "quy định sử dụng email và dữ liệu – chi nhánh tp. hồ chí minh",
  ],
  "trưởng các đơn vị": ["next.js (typescript)", "trưởng đơn vị"],
  tsvector: ["pgvector"],
  "tổng giám đốc": ["tổng giám đốc công ty cổ phần công nghệ an phát"],
  "upstash redis + bullmq": ["redis", "upstash"],
  "đơn vị soạn thảo": ["đơn vị", "đơn vị liên quan", "đơn vị đầu mối", "đơn vị đề xuất"],
};

function pureTests() {
  return [
    () =>
      test("Gộp thực thể: trong 82 cặp từng bị gộp chỉ 5 cặp đúng là một, dù so mọi tên với nhau", () => {
        const merges = Object.entries(OLD_MERGES).flatMap(([into, names]) => names.map((name) => [name, into]));
        assert.equal(merges.length, 82);
        const right = ["công nghệ an phát", "khảo sát mức độ hài lòng", "nội quy lao động hiện hành", "ocr pdf scan", "trưởng đơn vị"];
        assert.deepEqual(merges.filter(([name, into]) => !whyDifferent(name, into)).map(([name]) => name).sort(), right);
        const names = Object.entries(OLD_MERGES).flat(2);
        const allowed = names.flatMap((a, i) => names.slice(i + 1).filter((b) => !whyDifferent(a, b)).map((b) => [a, b]));
        assert.equal(allowed.length, right.length, JSON.stringify(allowed));
        assert.deepEqual(allowedPairs(names).sort(), allowed.sort());
        for (const [into, others] of Object.entries(OLD_MERGES)) {
          const [main] = compatibleParts([into, ...others], (name) => (name === into ? 2 : 1));
          assert.deepEqual(main.slice(1), others.filter((name) => right.includes(name)));
        }
      }),
    () =>
      test("Gộp thực thể: viết tắt, từ đệm và cách bỏ dấu thì được; khác nơi, năm, số, chức danh, loại văn bản thì không", () => {
        const same = [
          ["phòng CNTT", "Phòng Công nghệ thông tin"], ["BGĐ", "Ban Giám đốc"], ["Chủ tịch HĐQT", "Chủ tịch Hội đồng quản trị"],
          ["Chi nhánh TP. HCM", "Chi nhánh TP. Hồ Chí Minh"], ["Phòng CSKH", "Phòng Chăm sóc khách hàng"], ["đào tạo & phát triển", "đào tạo và phát triển"],
          ["Công ty TNHH MTV Hoà Bình", "Hòa Bình"], ["Quy Khen thuong", "Quỹ Khen thưởng"], ["Trưởng đơn vị", "Trưởng các đơn vị"],
        ];
        const different = [
          ["Người lao động chi nhánh Hà Nội", "Người lao động"], ["nhân viên mới", "Nhân viên"], ["Nội quy lao động 2025", "Nội quy lao động"],
          ["Quy chế công tác phí", "Quy định công tác phí"], ["Phó Giám đốc", "Giám đốc"], ["Tổng Giám đốc", "Giám đốc"], ["Ban Giám đốc", "Giám đốc"],
          ["Trưởng phòng Kế toán", "Phòng Kế toán"], ["Phòng Kế toán", "Phòng Kiểm toán"], ["CNTT", "Phòng Công nghệ thông tin"],
          ["Quyết định số 12/QĐ", "Quyết định số 15/QĐ"], ["Quy chế 2024", "Quy chế 2025"], ["Điều 1", "Điều 12"], ["sự cố mức 1", "sự cố mức 10"],
          ["Loại II", "Loại III"], ["An Phát Software", "An Phát Logistics"], ["Công ty", "Công ty Cổ phần Công nghệ An Phát"],
          ["Phòng Kế toán chi nhánh Hà Nội", "Phòng Kế toán chi nhánh Đà Nẵng"], ["nghỉ phép", "nghỉ phép năm"],
          ["báo cáo quý", "báo cáo quỹ"], ["chi phí thuê", "chi phí thuế"], ["vé máy bay", "máy bay"], ["các", "những"],
        ];
        for (const [a, b] of same) assert.deepEqual([whyDifferent(b, a), allowedPairs([a, b])], [null, [[a, b]]], `${a} / ${b}`);
        for (const [a, b] of different) assert.ok(whyDifferent(a, b) && whyDifferent(b, a), `${a} / ${b}`);
      }),
    () =>
      test("Gộp thực thể: tên mập mờ không nối hai tên khác nhau, nhóm quá đông thì bỏ cả nhóm", () => {
        const { pairs, refused } = mergePairs([["BGD", "Ban Giám đốc"], ["Bộ Giáo dục", "BGD"]], (name) => (name === "Ban Giám đốc" ? 2 : 1));
        assert.deepEqual(pairs, [{ from: "BGD", into: "Ban Giám đốc" }]);
        assert.deepEqual(refused.map((r) => r.names), [["Bộ Giáo dục", "Ban Giám đốc"]]);
        const crowd = mergePairs([["a", "b", "c"], ["c", "d", "e"]], () => 1, () => null, 4);
        assert.deepEqual([crowd.pairs, crowd.refused.map((r) => r.names.length)], [[], [5]]);
      }),
    () =>
      test("Gộp thực thể: các nhóm chồng nhau thành một, không gộp vào khái niệm đã mất", () => {
        const weight = (key: string) => ({ a: 1, b: 5, c: 9, x: 2, y: 2 })[key] ?? 0;
        assert.deepEqual(
          mergePairs([["a", "b"], ["b", "c"], ["y", "x"]], weight, () => null).pairs.sort((p, q) => p.from.localeCompare(q.from)),
          [{ from: "a", into: "c" }, { from: "b", into: "c" }, { from: "x", into: "y" }],
        );
      }),
    () =>
      test("Con số trong báo cáo: hiểu các cách viết, bắt được số không có trong đoạn được dẫn", () => {
        const values = (text: string) => [...figuresIn(text).keys()];
        assert.deepEqual(values("390 nghìn, 1.500.000 đồng, 2 tỷ, 0,5% và 99.9%"), [390_000, 1_500_000, 2_000_000_000, 0.5, 99.9]);
        assert.deepEqual(values("đoạn P3, chi nhánh CT07, v2"), []);
        const passage = { title: "Quy chế thưởng", content: "Mức thưởng tối thiểu 390.000 đồng, trả trước ngày 25/12/2025.", version: [] };
        assert.equal(whyRejected("Thưởng 390 nghìn đồng trước ngày 25", [passage]), null);
        assert.match(whyRejected("Thưởng 400 nghìn đồng", [passage])!, /400 nghìn không có trong đoạn/);
        assert.match(whyRejected("Thưởng 390.000 đồng", [])!, /không dẫn đoạn nào/);
        assert.equal(
          withoutUnsupported("Áp dụng tại TP. Hồ Chí Minh. Có 7 đơn vị tham gia. Trả trong năm 2025.", [passage]),
          "Áp dụng tại TP. Hồ Chí Minh. Trả trong năm 2025.",
        );
      }),
    () =>
      test("Con số trong báo cáo: của chi nhánh, công ty hay năm nào thì phải nói rõ", () => {
        const [hanoi, saigon, logistics, old, recent, single] = [
          "Quy định làm việc từ xa – Chi nhánh Hà Nội", "Quy định làm việc từ xa – Chi nhánh TP. Hồ Chí Minh (bản lưu)", "Sổ tay nhân viên – An Phát Logistics",
          "Quy chế nhân sự 2024", "Quy chế nhân sự 2025 (cập nhật)", "Đồ án – bản cuối",
        ];
        const words = versionWords([hanoi, saigon, logistics, "Sổ tay nhân viên – An Phát Software", old, recent, single]);
        assert.deepEqual([hanoi, saigon, logistics, old, recent, single].map((title) => words.get(title)!.join(" ")), ["hà nội", "hồ chí minh", "logistics", "2024", "2025", ""]);
        const passage = (title: string, content: string) => ({ title, content, version: words.get(title)! });
        const [three, two] = [passage(hanoi, "Tối đa 3 ngày mỗi tuần."), passage(logistics, "Tối đa 2 ngày mỗi tuần.")];
        assert.equal(whyRejected("Làm việc từ xa: Hà Nội 3 ngày, An Phát Logistics 2 ngày", [three, two]), null);
        assert.match(whyRejected("Chi nhánh Hà Nội cho làm việc từ xa 2 ngày", [three, two])!, /2 mà không nói đó là số của “logistics”/);
        assert.match(whyRejected("Nhân viên được làm việc từ xa 3 ngày", [three])!, /“hà nội”/);
        assert.equal(whyRejected("Nhân viên được làm việc từ xa 3 ngày", [three, passage(saigon, "Tối đa 3 ngày.")]), null, "nhiều nơi cùng quy định như nhau");
        assert.equal(whyRejected("Tại thành phố Hồ Chí Minh là 5 ngày", [passage(saigon, "Tối đa 5 ngày.")]), null);
        assert.equal(whyRejected("Hệ thống có 4 bước", [passage(single, "Gồm 4 bước.")]), null);
      }),
    () =>
      test("Trích dẫn viết sai kiểu được đưa về [#n], còn lại giữ nguyên", () => {
        const cases: [string, string][] = [
          ["Nghỉ 12 ngày [^1].", "Nghỉ 12 ngày [#1]."],
          ["Nghỉ 12 ngày [2]【3】.", "Nghỉ 12 ngày [#2][#3]."],
          ["Theo [#1, #3] và [1;2].", "Theo [#1][#3] và [#1][#2]."],
          ["Theo [ѣ1] và [ѣ2, ѣ3], [+#4].", "Theo [#1] và [#2][#3], [#4]."],
          ["Đúng rồi [#4].", "Đúng rồi [#4]."],
          ["Ngoặc rỗng [][#1][#2], cả [][3].", "Ngoặc rỗng [#1][#2], cả [#3]."],
          ["Năm [2024], mục [9], [1](https://a.vn), mảng [], [a1].", "Năm [2024], mục [9], [1](https://a.vn), mảng [], [a1]."],
        ];
        for (const [raw, expected] of cases) assert.equal(normalizeCitations(raw, 4), expected);
      }),
    () =>
      test("BM25: từ hiếm nặng hơn từ có ở mọi nơi, gõ không dấu cũng thấy, chỉ tìm trong tài liệu được xem", () => {
        const index = new Bm25Index(
          [
            ["hà nội", "Quy định công tác phí – Chi nhánh Hà Nội", "Phụ cấp lưu trú 320.000 đồng một ngày."],
            ["đà nẵng", "Quy định công tác phí – Chi nhánh Đà Nẵng", "Phụ cấp lưu trú 390.000 đồng một ngày."],
            ...["email", "tài sản", "bảo hành", "đào tạo"].map((name) => [
              name, `Quy định ${name} – Chi nhánh`, "Quy định này theo quy định chung của chi nhánh, mọi quy định khác bãi bỏ.",
            ]),
          ].map(([id, title, content]) => ({ id, sourceId: id, text: `${title}\n${content}` })),
        );
        const all = new Set(["hà nội", "đà nẵng", "email", "tài sản", "bảo hành", "đào tạo"]);
        const found = (question: string, allowed = all) => index.search(question, allowed, 2).map((hit) => hit.id);
        assert.deepEqual(found("Theo quy định của chi nhánh Đà Nẵng, phụ cấp lưu trú là bao nhiêu?"), ["đà nẵng", "hà nội"]);
        assert.deepEqual(found("phu cap luu tru da nang"), ["đà nẵng", "hà nội"]);
        assert.deepEqual(found("phụ cấp lưu trú", new Set(["email"])), []);
        assert.equal(index.search("phụ cấp lưu trú", all, 1)[0].coverage, 1);
        assert.ok(index.search("quy định giá vàng hôm nay", all, 1)[0].coverage < 0.25, "chỉ trùng chữ có ở mọi nơi");
        assert.deepEqual([found(""), new Bm25Index([]).search("gì", all, 3)], [[], []]);
      }),
    () =>
      test("Rerank: xếp theo điểm, bỏ đoạn 0 điểm, đoạn mô hình quên chấm giữ nguyên chỗ", () => {
        const chunks = ["a", "b", "c", "d"].map((chunkId) => ({ chunkId, sourceId: "", title: "", content: "", score: 0 }));
        const order = (...grades: [number, number][]) => orderByGrade(chunks, new Map(grades)).map((c) => `${c.chunkId}${c.rerankScore ?? ""}`).join(" ");
        assert.equal(order([0, 1], [1, 3], [2, 3], [3, 2]), "b3 c3 d2 a1");
        assert.equal(order([0, 0], [2, 3], [3, 1]), "c3 b d1");
        assert.equal(order([3, 3], [9, 3]), "a b c d3");
        assert.equal(order([0, 0], [1, 0], [2, 0], [3, 0]), "");
        const kept = (several: boolean) => passagesToKeep([3, 1, 2, 1, 2].map((rerankScore, i) => ({ ...chunks[0], chunkId: `${i}`, rerankScore })), 2, several).map((c) => c.rerankScore);
        assert.deepEqual([kept(false), kept(true)], [[3, 1], [3, 1, 2, 2]], "câu so sánh, liệt kê giữ thêm mọi đoạn từ 2 điểm");
      }),
    () =>
      test("Câu hỏi: nhận ra câu so sánh, liệt kê; chỉ nêu tên văn bản thì biết đúng những văn bản nào", () => {
        const several = ["So sánh phụ cấp lưu trú của ba chi nhánh.", "Liệt kê việc Phòng Kế toán phụ trách.", "Chi nhánh nào có phụ cấp lưu trú cao nhất?", "Nội quy năm 2025 thay đổi những gì?", "Tóm tắt nội quy lao động.", "Chi nhánh thưởng nhiều nhất trả lương ngày nào?", "Đơn vị duyệt mua sắm ở Hà Nội còn giữ hồ sơ gì?", "Nơi quản lý tài sản có phải là nơi duyệt công tác không?"];
        const single = ["Phụ cấp lưu trú của chi nhánh Đà Nẵng là bao nhiêu?", "Ai phê duyệt gói mua sắm trên 200 triệu đồng?", "Đổi mật khẩu bao lâu một lần?", "Chi nhánh Hà Nội cho làm từ xa nhiều nhất mấy ngày?", "Người lao động còn được nghỉ thêm mấy ngày?"];
        assert.deepEqual([several.filter((q) => !asksForSeveral(q)), single.filter(asksForSeveral)], [[], []]);
        const withoutAccents = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "D");
        const bare = [...single, "Ở chi nhánh Hà Nội tài sản được kiểm kê mấy lần?", "Phòng nào cập nhật phần mềm?"].map(withoutAccents);
        assert.deepEqual([several.map(withoutAccents).filter((q) => !asksForSeveral(q)), bare.filter(asksForSeveral)], [[], []], "gõ không dấu");
        assert.deepEqual([...several, ...single].filter(asksInSteps), [several[2], ...several.slice(-3)], "phải tìm ra nơi nào, đơn vị nào trước");
        const titles = [
          ...["Quy chế công tác phí", "Quy định quản lý tài sản", "Quy trình xử lý sự cố"].flatMap((kind) => [`${kind} – Chi nhánh Hà Nội`, `${kind} – Chi nhánh Đà Nẵng`]),
          "Nội quy lao động – ban hành năm 2024", "Nội quy lao động – ban hành năm 2025", "CHINH_SACH_BAO_HANH_2025",
        ].map((title, id) => ({ id, title }));
        const named = (question: string) => documentsMeant(namesOfDocuments(question, titles.map(({ title }) => title)), titles).map(({ id }) => id).join(" ");
        assert.equal(named("Các chi nhánh quy định công tác phí khác nhau ra sao?"), "0 1");
        assert.equal(named("So sánh quy trình xử lý sự cố của chi nhánh Đà Nẵng với chi nhánh Hà Nội."), "4 5");
        assert.equal(named("Quy định của chi nhánh Hà Nội gồm những gì?"), "0 2 4");
        assert.equal(named("Nội quy lao động 2025 thay đổi những gì so với 2024?"), "6 7");
        assert.equal(named("So sánh phụ cấp lưu trú của ba chi nhánh."), "", "phụ cấp là một phần của văn bản");
        assert.equal(named("Tài sản cố định của các chi nhánh khác nhau thế nào?"), "", "không ghép “sự cố” với “quy định”");
        assert.equal(named("So sánh các quy định."), "");
        assert.equal(named("Chi nhánh Hà Nội quy định gì về quản lý tài sản?"), "2");
        assert.equal(named("Quy định về sự cố của công ty là gì?"), "4 5");
        assert.equal(named("quy dinh cong tac phi cua chi nhanh da nang"), "1", "gõ không dấu");
        assert.equal(named("Chính sách bảo hành nói gì?"), "8", "tên tệp không dấu");
        const places = (question: string) => forPlacesAsked(question, [...titles, { id: 9, title: "Sổ tay nhân viên – An Phát Software" }]).map(({ id }) => id).join(" ");
        assert.equal(places("Ở chi nhánh Hà Nội, đơn vị duyệt mua sắm còn làm gì?"), "0 2 4 6 7 8", "văn bản không nêu nơi nào thì dùng chung");
        assert.equal(places("o an phat software, phong truc su co con lam gi?"), "6 7 8 9", "gõ không dấu");
        assert.equal(places("Đơn vị duyệt mua sắm còn làm gì?").split(" ").length, 10);
        const spelled = (question: string) => spellOut(question, titles.map(({ title }) => title));
        assert.equal(spelled("Quy định về CTP ở ĐN, cn hn?"), "Quy định về công tác phí ở Đà Nẵng, Chi nhánh Hà Nội?");
        assert.equal(spelled("qlts o hn"), "quan ly tai san o Ha Noi");
        for (const same of ["VPN hỏng thì gọi PC hay KPI?", "QUY ĐỊNH CỦA CÔNG TY"]) assert.equal(spelled(same), same, "không đoán bừa; “phí – Chi” không thành “PC”");
      }),
    () =>
      test("Sổ tay dài: chỉ đọc phần nói về điều được hỏi; văn bản ngắn đọc nguyên", () => {
        const book = (title: string, headings: string[]) => headings.map((heading, i) => ({ sourceId: title, title, heading, content: `${title}\n${heading}\nNội dung ${i}` }));
        const rest = Array.from({ length: 40 }, (_, i) => `Điều ${i + 10}. Nội quy`);
        const handbook = (company: string) => book(`Sổ tay nhân viên – ${company}`, ["Điều 1. Mua sắm: báo giá", "Điều 2", "Điều 3. Mua sắm: hồ sơ", ...rest]);
        const passages = [...handbook("An Phát Software"), ...handbook("An Phát Logistics"), ...book("Quy trình mua sắm – Chi nhánh Hà Nội", ["Điều 1. Báo giá", "Điều 2. Hồ sơ"])];
        // The end of the line cut the words off this heading; they stand in the text.
        passages[1].content += " mua sắm";
        const read = (question: string) => {
          const said = namesOfDocuments(question, passages.map(({ title }) => title));
          const meant = documentsMeant(said, passages);
          return partsMeant(said, meant, ({ heading }) => [heading]).map((passage) => passages.indexOf(passage)).join(" ");
        };
        assert.equal(read("An Phát Software quy định gì về mua sắm?"), "0 1 2");
        assert.equal(read("So sánh mua sắm của An Phát Software và An Phát Logistics."), "0 1 2 43 45");
        assert.equal(read("Mua sắm ở chi nhánh Hà Nội khác An Phát Software thế nào?"), "0 1 2 86 87");
        assert.equal(read("Tóm tắt sổ tay An Phát Software.").split(" ").length, 43);
        passages.slice(0, 43).forEach((passage, i) => (passage.heading = i ? "Điều" : "Điều 1. Thay thế quy trình mua sắm"));
        assert.equal(read("So sánh sổ tay An Phát Software với mua sắm.").split(" ").length, 45, "một điều chưa phải là một phần");
      }),
    () =>
      test("Câu trả lời: tách bảng khỏi lời văn, cả khi bảng đang viết dở hay thiếu ô", () => {
        const table = "Kết quả:\n\n| Nơi | Mức |\n| :--- | ---: |\n| Hà Nội | **320.000** [#1] |\n| Đà Nẵng |";
        const rows = [["Hà Nội", "**320.000** [#1]"], ["Đà Nẵng", ""]];
        assert.deepEqual(splitTables(`${table}\n\nHết.`), [{ text: "Kết quả:" }, { header: ["Nơi", "Mức"], rows }, { text: "Hết." }]);
        assert.deepEqual(splitTables("| a \\| b | c<br>d |\n|---|---|"), [{ header: ["a | b", "c\nd"], rows: [] }]);
        for (const text of ["| Nơi | Mức |", "a | b\nc", "- một\n- hai"]) assert.deepEqual(splitTables(text), [{ text }]);
      }),
    () =>
      test("Hỏi mô hình: mô hình chính trước; nó lỗi, hết lượt hay quá chậm thì mô hình kế tiếp trả lời", async () => {
        const ask = async (replies: Record<string, string | null>, rpm = 0) => {
          const asked: string[] = [];
          const answer = await firstToAnswer(Object.keys(replies), { rpm, budgetMs: 300 }, async (model, timeoutMs) => {
            asked.push(model);
            const reply = replies[model];
            if (reply === null) return new Promise<string>((_, reject) => setTimeout(() => reject(new Error("aborted")), timeoutMs));
            if (reply.startsWith("[")) throw new Error(reply);
            return reply;
          }).catch((error: Error) => error.message);
          return `${asked.join(" ")}: ${answer}`;
        };
        const [down, dayOver] = ["[503 Service Unavailable] quá tải", "[429 Too Many Requests] GenerateRequestsPerDay"];
        assert.equal(await ask({ a: "1", b: "2" }), "a: 1");
        assert.equal(await ask({ a: down, b: "2" }), "a b: 2");
        assert.equal(await ask({ a: null, b: "2" }), "a b: 2");
        assert.equal(await ask({ a: null }), "a: aborted");
        assert.equal(await ask({ a: down, b: down }), `a b: ${down}`);
        assert.equal(await ask({ c: dayOver, b: "2" }), "c b: 2");
        assert.equal(await ask({ c: "1", b: "2" }), "b: 2", "hết hạn mức ngày thì hôm đó không hỏi lại");
        assert.deepEqual([await ask({ d: "1", e: "2" }, 1), await ask({ d: "1", e: "2" }, 1)], ["d: 1", "e: 2"]);
        assert.match(await ask({ d: "1", e: "2" }, 1), /^: No e request slot/);
      }),
    () =>
      test("Chấm truy hồi: đúng tài liệu, đúng điều, giá trị trọn vẹn; không tính dấu và chỗ xuống dòng", () => {
        assert.ok(states("được nghỉ tối đa 3\nngày.", "3 ngày") && states("(4 MUC)", "4 mức"));
        for (const [text, value] of [["nghỉ 13 ngày", "3 ngày"], ["29.000.000 đồng", "29.000"], ["1,5 lần", "5 lần"], ["Điều 4. Tỷ lệ", "4 mức"]]) assert.ok(!states(text, value), text);
        const passage = { title: "Quy chế nhân sự 2025 (bản lưu)", content: "Điều 5. Nghỉ ốm\nQuá 3 ngày phải có giấy xác nhận." };
        const wanted = { expectedSources: ["Quy chế nhân sự 2025"], expectedClause: "Nghỉ ốm", expectedText: ["3 ngày"] };
        assert.ok(isExpected(passage, wanted) && isExpected(passage, {}));
        for (const other of [{ expectedSources: ["2024"] }, { expectedClause: "Thử việc" }, { expectedText: ["5 ngày"] }]) assert.ok(!isExpected(passage, { ...wanted, ...other }));
      }),
  ];
}

async function main() {
  const [llmPort, neo4jPort] = [await startLlm(), await startNeo4jProxy()];
  for (const run of pureTests()) await run();

  const server = postgres(POSTGRES_URL, { max: 1, onnotice: () => undefined });
  const neo = neo4j.driver(NEO4J_URI, neo4j.auth.basic("neo4j", NEO4J_PASSWORD));
  const cypher = async (query: string, params: Record<string, unknown> = {}) =>
    (await neo.executeQuery(query, params)).records.map((record) => record.toObject());
  const [{ nodes }] = await Promise.all([cypher("MATCH (n) RETURN toFloat(count(n)) AS nodes"), server`SELECT 1`])
    .then(([rows]) => rows)
    .catch((error: Error) => {
      print(`Không kết nối được cơ sở dữ liệu thử (${error.message}).\nHãy chạy: docker compose -f docker-compose.test.yml up -d --wait`);
      process.exit(1);
    });
  if (nodes) {
    print(`${NEO4J_URI} đang có ${nodes} nút. Bài thử này xoá toàn bộ đồ thị nên chỉ chạy trên cơ sở dữ liệu trống.`);
    process.exit(1);
  }

  const database = `test_graph_${Date.now()}`;
  await server.unsafe(`CREATE DATABASE ${database}`);
  const url = new URL(POSTGRES_URL);
  url.pathname = `/${database}`;
  Object.assign(process.env, {
    POSTGRES_URL: url.href,
    AUTH_SECRET: "test",
    NEO4J_URI: `bolt://127.0.0.1:${neo4jPort}`,
    NEO4J_USERNAME: "neo4j",
    NEO4J_PASSWORD,
    LLM_PROVIDER: "local",
    LOCAL_LLM_URL: `http://127.0.0.1:${llmPort}/v1`,
  });

  // Only now: these modules read the settings above when they are loaded.
  const schema = await import("../src/lib/db/schema");
  const { db } = await import("../src/lib/db");
  const { processSource } = await import("../src/lib/rag/pipeline");
  const { recordedBuild } = await import("../src/lib/graph/graphrag");
  const { graphStates } = await import("../src/lib/graph/document-state");
  const { chunksNaming, deleteGraphBySourceId, graphSourceIds, organisationsIn, replaceSourceGraph } = await import("../src/lib/graph/queries");
  const { ensureGraphIndexes } = await import("../src/lib/graph/client");
  const { spreadOverTopics } = await import("../src/lib/graph/cross-document-conflicts");
  const { communitiesView, entitiesView } = await import("../src/lib/graph/explore");
  const { evidenceOf, localGraphContext } = await import("../src/lib/graph/global-search");
  const { plannedSplits, splitWrongMerges } = await import("../src/lib/graph/undo-merges");
  const { listStaleSourceIds } = await import("../src/lib/ai-status");
  const { reindexChunk } = await import("../src/lib/rag/reindex-chunk");
  const { renewVectors, staleChunks } = await import("../src/lib/rag/reembed");
  const { dropNearDuplicates, hybridSearch } = await import("../src/lib/rag/retrieve");
  const { retrieveContext } = await import("../src/lib/langgraph/router");
  const { conflictFlags, documentChunks, graphBuilds, graphCommunities, sources } = schema;

  const setup = postgres(url.href, { max: 1, onnotice: () => undefined });
  await setup.unsafe(await readFile(path.join(__dirname, "init-db.sql"), "utf8"));
  for (const statement of await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema))) {
    await setup.unsafe(statement);
  }
  await setup.unsafe(await readFile(path.join(__dirname, "rag-upgrade.sql"), "utf8"));
  await setup.end();
  const folder = await mkdtemp(path.join(tmpdir(), "test-graph-"));

  /* ---------------- helpers ---------------- */

  const fileOf = (id: string) => path.join(folder, `${id}.md`);
  async function upload(title: string, text: string) {
    const id = randomUUID();
    await writeFile(fileOf(id), text);
    await db.insert(sources).values({ id, title, fileUrl: fileOf(id), mimeType: "text/markdown" });
    await processSource(id);
    return id;
  }
  /** A new version of the document: its community report is out of date. */
  async function revise(id: string, topic: string, extra: string) {
    await writeFile(fileOf(id), documentText(topic, extra));
    await processSource(id);
  }
  async function remove(id: string) {
    await deleteGraphBySourceId(id);
    await db.delete(sources).where(eq(sources.id, id));
  }
  const statusOf = async (id: string) =>
    (await db.select({ status: sources.status }).from(sources).where(eq(sources.id, id)))[0].status;
  const stateOf = async (id: string) => (await graphStates([id])).get(id);
  const chunkIds = async (id: string) =>
    (await db.select({ id: documentChunks.id }).from(documentChunks).where(eq(documentChunks.sourceId, id)).orderBy(asc(documentChunks.id))).map((row) => row.id);
  /** All the graph knows about a document, down to the communities of its concepts. */
  const knowledgeOf = (sourceId: string) =>
    cypher(
      `MATCH (e:Entity {sourceId: $sourceId})-[:INSTANCE_OF]->(c:Concept)
       OPTIONAL MATCH (c)-[:IN_COMMUNITY]->(m:Community)
       WITH e, c, m ORDER BY m.id
       RETURN e.chunkId AS chunk, e.label AS label, c.key AS concept, c.description AS description, collect(m.id) AS communities
       ORDER BY chunk, label
       UNION ALL
       MATCH (f:Fact {sourceId: $sourceId})
       RETURN f.chunkId AS chunk, f.subject AS label, f.value AS concept, null AS description, [] AS communities ORDER BY chunk, label`,
      { sourceId },
    );
  /** What readers see: the reports in Postgres and the communities in Neo4j. */
  const published = async () => ({
    reports: await db.select().from(graphCommunities).where(gte(graphCommunities.level, 0)).orderBy(asc(graphCommunities.id)),
    communities: await cypher(
      `MATCH (m:Community) OPTIONAL MATCH (c:Concept)-[:IN_COMMUNITY]->(m)
       WITH m, c ORDER BY c.key RETURN m.id AS id, m.title AS title, collect(c.key) AS concepts ORDER BY id`,
    ),
  });
  const lastRun = async () => (await db.select().from(graphBuilds).orderBy(desc(graphBuilds.startedAt)).limit(1))[0];
  /** Reports the LLM writes while `work` runs. */
  async function reportsDuring(work: () => Promise<unknown>) {
    const before = llm.reports;
    await work();
    return llm.reports - before;
  }
  const llmBack = () => void Object.assign(llm, { refuses: nothing, findings: oneEach, summary: "Tóm tắt" });
  const conceptOf = async (sourceId: string) =>
    Object.fromEntries((await knowledgeOf(sourceId)).map((row) => [row.label as string, row.concept as string]));

  /* ---------------- tests ---------------- */

  await test("Mâu thuẫn: chủ đề nhiều cặp không đẩy cặp duy nhất của chủ đề khác ra ngoài", () => {
    const pair = (subject: string, i: number) => ({
      subject, attribute: "mức", leftValue: "0", leftChunkId: "a", rightValue: String(i), rightChunkId: "b", rightSourceId: "s",
    });
    const picked = spreadOverTopics([...Array.from({ length: 200 }, (_, i) => pair("lớn", i)), pair("nhỏ", 0)], 120);
    assert.equal(picked.length, 120);
    assert.ok(picked.some((c) => c.subject === "nhỏ"));
  });

  const docs = new Map<string, string>();
  let newer = "";
  const newerText = documentText("Khen thưởng", bonus(2)).replace("[[Quỹ Khen thưởng]]", "[[Quy Khen thuong]]");
  await test("Nạp tài liệu: có thực thể, dữ kiện và mâu thuẫn giữa hai phiên bản", async () => {
    for (const topic of TOPICS) {
      docs.set(topic, await upload(`Quy định ${topic}`, documentText(topic, topic === "Khen thưởng" ? bonus(1) : "")));
    }
    newer = await upload("Quy định Khen thưởng 2026", newerText);
    for (const id of [...docs.values(), newer]) {
      assert.equal(await statusOf(id), "completed");
      assert.equal(await stateOf(id), null);
      assert.equal((await knowledgeOf(id)).filter((row) => row.description !== undefined && row.label !== "thưởng Tết").length, 6);
    }
    const flags = await db.select().from(conflictFlags);
    assert.deepEqual(flags.map((f) => [f.leftText, f.rightText].sort()), [["1 tháng lương", "2 tháng lương"]]);
  });

  await test("Dựng cộng đồng: mỗi chủ đề một báo cáo; dựng lại khi không có gì đổi thì không gọi LLM", async () => {
    assert.equal(await reportsDuring(() => recordedBuild()), TOPICS.length);
    const { reports, communities } = await published();
    assert.equal(reports.length, TOPICS.length);
    assert.deepEqual(reports.map((r) => r.id), communities.map((c) => c.id));
    assert.ok(reports.every((r) => r.findings.length && r.contentHash));
    assert.equal((await db.select().from(graphCommunities)).length, TOPICS.length, "bản nháp phải được dọn");
    assert.equal((await lastRun()).status, "done");
    assert.deepEqual(await cypher(`MATCH (a:Alias)-[:ALIAS_OF]->(c:Concept) RETURN a.key AS a, c.key AS c`), [
      { a: "quy khen thuong", c: "quỹ khen thưởng" },
    ]);
    assert.equal(await reportsDuring(() => recordedBuild()), 0);
  });

  await test("LLM đồng ý gộp tất cả: chỉ tên viết tắt được gộp, nhật ký ghi rõ; không còn cặp nào thì không hỏi", async () => {
    assert.equal(llm.confirmations, 0, "chưa có cặp tên nào giống nhau để hỏi");
    const names = ["Phòng CNTT", "Phòng Công nghệ thông tin", "Phòng Kế toán", "Phòng Pháp chế", "Báo cáo quý", "Báo cáo quỹ", "Quy chế 2024", "Quy chế 2025"];
    const id = await upload("Sơ đồ tổ chức", `## Điều 1. Đơn vị\n\nCác đơn vị gồm ${names.map((name) => `[[${name}]]`).join(", ")}.\n`);
    llm.refuses = isConfirmation;
    await recordedBuild();
    assert.equal(new Set(Object.values(await conceptOf(id))).size, names.length, "LLM hỏng thì không gộp gì");
    assert.match((await lastRun()).log ?? "", /1 cặp tên có thể trùng, hỏi (\S+)[\s\S]*! \1 không trả lời được/);

    llmBack();
    await recordedBuild();
    const concepts = await conceptOf(id);
    assert.equal(concepts["Phòng CNTT"], concepts["Phòng Công nghệ thông tin"]);
    assert.equal(new Set(Object.values(concepts)).size, names.length - 1);
    const log = (await lastRun()).log ?? "";
    assert.match(log, /\+ phòng công nghệ thông tin → phòng cntt|\+ phòng cntt → phòng công nghệ thông tin/);
    assert.match(log, /− không gộp báo cáo quỹ \| báo cáo quý: “quý” khác “quỹ”/);
    assert.equal(llm.confirmations, 1);
    await recordedBuild();
    assert.equal(llm.confirmations, 1, "không còn cặp nào để hỏi");

    // An earlier build had folded them all into one. Each mention still knows its own name.
    const before = await conceptOf(id);
    const [into, ...others] = [...new Set(Object.values(before))];
    await cypher(
      `MATCH (into:Concept {key: $into}) UNWIND $others AS name
       MATCH (old:Concept {key: name})<-[r:INSTANCE_OF]-(e:Entity) DELETE r MERGE (e)-[:INSTANCE_OF]->(into)
       WITH DISTINCT into, old, name
       CALL (into, old) { MATCH (a:Alias)-[r:ALIAS_OF]->(old) DELETE r MERGE (a)-[:ALIAS_OF]->(into) }
       MERGE (alias:Alias {key: name}) MERGE (alias)-[:ALIAS_OF]->(into) DETACH DELETE old`,
      { into, others },
    );
    const folded = await conceptOf(id);
    assert.deepEqual([...new Set(Object.values(folded))], [into]);
    const planned = (await plannedSplits()).flatMap((concept) => concept.split);
    assert.equal(planned.length, others.length);
    assert.deepEqual(await conceptOf(id), folded, "chỉ liệt kê thì không được ghi gì");
    await splitWrongMerges();
    assert.deepEqual(await conceptOf(id), before);
    assert.deepEqual((await plannedSplits()).flatMap((concept) => concept.split), []);
    assert.deepEqual(await cypher(`MATCH (c:Concept) WHERE NOT (c)<-[:INSTANCE_OF]-() RETURN c.key`), []);
    await remove(id);
    await recordedBuild();
  });

  await test("Xử lý lại: giữ mã đoạn, cộng đồng, mô tả, tên gộp và mâu thuẫn", async () => {
    const [ids, known] = [await chunkIds(newer), await knowledgeOf(newer)];
    assert.ok(known.some((row) => (row.communities as string[]).length), "chưa có khái niệm nào thuộc cộng đồng");
    await processSource(newer);
    assert.deepEqual(await chunkIds(newer), ids);
    assert.deepEqual(await knowledgeOf(newer), known);
    assert.equal((await db.select().from(conflictFlags)).length, 1);
  });

  await test("Xoá tài liệu đã thuộc cộng đồng rồi tải lên lại: đồ thị và mâu thuẫn vẫn đủ", async () => {
    const other = await knowledgeOf(docs.get("Mật khẩu")!);
    await remove(newer);
    await remove(docs.get("Nghỉ phép")!);
    assert.deepEqual((await graphSourceIds()).sort(), TOPICS.filter((t) => t !== "Nghỉ phép").map((t) => docs.get(t)!).sort());
    assert.deepEqual(await cypher(`MATCH (c:Concept) WHERE c.key CONTAINS "nghỉ phép" RETURN c.key`), []);

    newer = await upload("Quy định Khen thưởng 2026", newerText);
    docs.set("Nghỉ phép", await upload("Quy định Nghỉ phép", documentText("Nghỉ phép")));
    assert.equal((await knowledgeOf(newer)).length, 7);
    assert.equal((await knowledgeOf(docs.get("Nghỉ phép")!)).length, 6);
    assert.equal((await db.select().from(conflictFlags)).length, 1);
    assert.deepEqual(await knowledgeOf(docs.get("Mật khẩu")!), other);
  });

  await test("Báo cáo: bỏ phát hiện không dẫn đoạn hoặc nêu số không có trong đoạn được dẫn", async () => {
    await recordedBuild();
    await revise(docs.get("Mua sắm")!, "Mua sắm", "Hạn mức là 390.000 đồng.");
    let right = "";
    llm.summary = "Quy định về mua sắm. Có 7 phòng ban tham gia.";
    llm.findings = ([{ passages }]) => {
      const holds = passages.find((p) => p.text.includes("390.000"))!;
      const other = passages.find((p) => p !== holds)!;
      right = holds.text;
      const finding = (summary: string, ...cited: string[]) => ({ summary, explanation: "Hạn mức là 390 nghìn đồng.", passages: cited });
      return [
        finding("Đúng đoạn", holds.label),
        finding("Đúng một trong hai đoạn", other.label, holds.label),
        finding("Sai đoạn", other.label),
        finding("Không dẫn đoạn"),
        finding("Đoạn không có thật", "P99"),
        finding("Hạn mức 400.000 đồng", holds.label),
      ];
    };
    const { communities } = await recordedBuild();
    assert.deepEqual([communities.reportsWritten, communities.findingsDropped], [1, 4]);
    const report = (await published()).reports.find((r) => r.title.includes("Mua sắm"))!;
    assert.equal(report.summary, "Quy định về mua sắm.");
    assert.deepEqual(report.findings.map((f) => [f.summary, f.chunkIds.length, f.sourceIds.length]), [["Đúng đoạn", 1, 1], ["Đúng một trong hai đoạn", 2, 2]]);
    const [cited] = await db.select().from(documentChunks).where(eq(documentChunks.id, report.findings[0].chunkIds[0]));
    assert.equal(cited.content.replace(/\s+/g, " "), right);
    assert.match((await lastRun()).log ?? "", /bỏ phát hiện “Hạn mức 400\.000 đồng” nêu 400\.000 không có trong đoạn được dẫn/);

    // Once another branch has its own version of the document, a figure needs the name of its branch.
    const rename = (topic: string, title: string) => db.update(sources).set({ title }).where(eq(sources.id, docs.get(topic)!));
    llm.findings = ([{ passages }]) => [{ summary: "Hạn mức của Chi nhánh Hà Nội", explanation: "Là 390.000 đồng.", passages: passages.map((p) => p.label) }];
    await rename("Mua sắm", "Quy định Mua sắm – Chi nhánh Hà Nội");
    assert.equal(await reportsDuring(() => recordedBuild()), 0, "mới có một bản thì chưa cần nói rõ");
    await rename("Kho vận", "Quy định Mua sắm – Chi nhánh Đà Nẵng");
    assert.equal(await reportsDuring(() => recordedBuild()), 1, "báo cáo cũ không nói 390.000 là của Hà Nội");
    const renamed = (await published()).reports.find((r) => r.title.includes("Hà Nội"))!;
    assert.deepEqual(renamed.findings.map((f) => f.summary), ["Hạn mức của Chi nhánh Hà Nội"]);
    assert.equal(await reportsDuring(() => recordedBuild()), 0);
    for (const topic of ["Mua sắm", "Kho vận"]) await rename(topic, `Quy định ${topic}`);

    // Every point keeps a passage of its own, however many the first one cites.
    const point = (...chunkIds: string[]) => ({ description: "", score: 1, findings: [{ summary: "", explanation: "", chunkIds, sourceIds: chunkIds }] });
    const many = Array.from({ length: 30 }, (_, i) => `a${i}`);
    const evidence = evidenceOf([point(...many), point("b"), point("a0", "c")]);
    assert.deepEqual(evidence.slice(0, 4), ["a0", "b", "a1", "c"]);
    assert.ok(evidence.length < many.length);
    llmBack();
    await revise(docs.get("Mua sắm")!, "Mua sắm", "");
    await recordedBuild();
  });

  await test("LLM hỏng khi xử lý lại: đồ thị cũ còn nguyên và tài liệu được đánh dấu", async () => {
    const known = await knowledgeOf(newer);
    llm.refuses = () => true;
    await processSource(newer);
    assert.equal(await statusOf(newer), "completed");
    assert.equal(await stateOf(newer), "failed");
    assert.deepEqual(await knowledgeOf(newer), known);

    // One of the two passages cannot be read, and contradictions cannot be checked.
    llm.refuses = (prompt) => prompt.includes("Quy Khen thuong") || prompt.startsWith("Mỗi cặp");
    await processSource(newer);
    assert.equal(await stateOf(newer), "partial");
    assert.deepEqual(await knowledgeOf(newer), known);
    assert.equal((await db.select().from(conflictFlags)).length, 1, "không kiểm tra được không có nghĩa là hết mâu thuẫn");

    llmBack();
    await processSource(newer);
    assert.equal(await stateOf(newer), null);
  });

  await test("Neo4j mất kết nối: tài liệu vẫn tìm được, không tốn lượt LLM, chạy lại thì đủ", async () => {
    const id = docs.get("Kho vận")!;
    const [known, calls, started] = [await knowledgeOf(id), llm.extractions, Date.now()];
    setNeo4j(false);
    await processSource(id);
    setNeo4j(true);
    assert.equal(await statusOf(id), "completed");
    assert.equal(await stateOf(id), "failed");
    assert.equal(llm.extractions, calls);
    assert.ok(Date.now() - started < 15_000, `mất ${Date.now() - started} ms`);
    assert.deepEqual(await knowledgeOf(id), known);
    await processSource(id);
    assert.equal(await stateOf(id), null);
  });

  await test("LLM hỏng khi dựng cộng đồng: báo cáo và cộng đồng đang dùng còn nguyên", async () => {
    await recordedBuild();
    await revise(docs.get("Mua sắm")!, "Mua sắm", "[[Nhà cung cấp]]");
    await revise(docs.get("Kho vận")!, "Kho vận", "[[Thủ kho]]");
    const before = await published();
    llm.refuses = isReport;
    await assert.rejects(recordedBuild(), /chưa viết được/);
    assert.deepEqual(await published(), before);
    assert.equal((await lastRun()).status, "failed");
    llmBack();
    assert.equal(await reportsDuring(() => recordedBuild()), 2, "chỉ hai cộng đồng vừa đổi phải viết lại");
  });

  await test("Hết lượt LLM giữa chừng: giữ bản cũ, lần sau chỉ viết phần còn thiếu", async () => {
    for (const topic of ["Mua sắm", "Đào tạo", "Kho vận"]) await revise(docs.get(topic)!, topic, "[[Bản sửa đổi]]");
    const before = await published();
    const limit = llm.reports + 1;
    llm.refuses = (prompt) => isReport(prompt) && llm.reports >= limit;
    const first = await reportsDuring(() => assert.rejects(recordedBuild(), /chưa viết được/));
    assert.equal(first, 1);
    assert.deepEqual(await published(), before);
    llmBack();
    const stats = await recordedBuild();
    assert.equal(stats.communities.failed, 0);
    assert.equal(stats.communities.reportsWritten + first + stats.communities.reportsReused, stats.communities.total + first);
    assert.ok(stats.communities.reportsReused > 0, "bản nháp phải được dùng lại");
    assert.equal((await db.select().from(graphCommunities)).length, stats.communities.total, "bản nháp phải được dọn");
  });

  await test("Một báo cáo lẻ bị lỗi: vẫn công bố, cộng đồng đó giữ báo cáo cũ rồi được viết bù", async () => {
    for (const topic of ["Mua sắm", "Đào tạo", "Kho vận"]) await revise(docs.get(topic)!, topic, "");
    await recordedBuild();
    const reportOf = async (topic: string) => (await published()).reports.find((r) => r.title.includes(topic));
    const before = await reportOf("Kho vận");
    await revise(docs.get("Kho vận")!, "Kho vận", "Bổ sung thời hạn kiểm kê.");
    llm.refuses = (prompt) => isReport(prompt) && prompt.includes("Kho vận");
    const stats = await recordedBuild();
    assert.deepEqual([stats.communities.total, stats.communities.failed], [TOPICS.length, 1]);
    const kept = await reportOf("Kho vận");
    assert.deepEqual([kept?.contentHash, kept?.findings], [before?.contentHash, before?.findings]);
    llmBack();
    assert.equal(await reportsDuring(() => recordedBuild()), 1);
  });

  await test("Tài liệu xoá lúc Neo4j mất kết nối: lần dựng sau dọn phần còn sót", async () => {
    const id = docs.get("Đào tạo")!;
    await db.delete(sources).where(eq(sources.id, id));
    docs.delete("Đào tạo");
    assert.ok((await graphSourceIds()).includes(id));
    await recordedBuild();
    assert.ok(!(await graphSourceIds()).includes(id));
    assert.ok(!JSON.stringify(await published()).includes("Đào tạo"));
  });

  await test("Neo4j trống: không dựng đè lên báo cáo đang có; trích xuất lại thì khôi phục", async () => {
    const { reports } = await published();
    await cypher(`MATCH (n) DETACH DELETE n`);
    await assert.rejects(recordedBuild(), /--reextract/);
    assert.deepEqual((await published()).reports, reports);
    await recordedBuild({ reextract: true });
    assert.deepEqual((await graphSourceIds()).sort(), [...docs.values(), newer].sort());
    assert.equal((await published()).communities.length, reports.length);
  });

  await test("Phân quyền: người chỉ đọc được một phần cộng đồng không thấy tên tài liệu khác", async () => {
    const secret = await upload("Lương ban giám đốc", documentText("Khen thưởng", "[[Lương tổng giám đốc]]"));
    await recordedBuild();
    const everything = [...docs.values(), newer, secret];
    assert.match(JSON.stringify(await communitiesView(everything)), /Lương ban giám đốc/);
    assert.match(JSON.stringify(await entitiesView(everything)), /Lương ban giám đốc/);
    const context = await localGraphContext(await chunkIds(newer), [newer]);
    assert.match(context, /Quy định Khen thưởng 2026/);
    for (const view of [await communitiesView([newer]), await entitiesView([newer]), context]) {
      assert.doesNotMatch(JSON.stringify(view), /giám đốc|"Quy định Khen thưởng"|Quy định Khen thưởng \+/);
    }

    // No finding cites the document they cannot read, but the title was written from it as well.
    llm.findings = (reported) => oneEach(reported.filter(({ title }) => !title.includes("giám đốc")));
    await revise(secret, "Khen thưởng", "[[Lương tổng giám đốc]] [[Phụ cấp]]");
    await recordedBuild();
    const others = [docs.get("Khen thưởng")!, newer];
    const report = (await published()).reports.find((r) => r.title.includes("Lương ban giám đốc"))!;
    assert.deepEqual(new Set(report.findings.flatMap((f) => f.sourceIds)), new Set(others));
    for (const view of [await communitiesView(others), await entitiesView(others)]) {
      assert.doesNotMatch(JSON.stringify(view), /giám đốc/);
      assert.match(JSON.stringify(view), /Khen thưởng/);
    }
    llmBack();
    await remove(secret);
    await recordedBuild();
  });

  await test("24 tài liệu ghi cùng lúc với khái niệm chung: không lỗi, không thiếu", async () => {
    const strangers = Array.from({ length: 24 }, () => randomUUID());
    await Promise.all(
      strangers.map(async (sourceId, i) => {
        await ensureGraphIndexes();
        const entities = Array.from({ length: 12 }, (_, j) => {
          const label = `Khái niệm chung ${(i * 7 + j * (i % 5 + 1)) % 30}`;
          return { label, canonicalLabel: label.toLowerCase(), type: "CONCEPT", description: "" };
        });
        await replaceSourceGraph(sourceId, [{ sourceId, chunkId: randomUUID(), entities, relations: [], conflicts: [] }]);
      }),
    );
    const present = await graphSourceIds();
    assert.ok(strangers.every((id) => present.includes(id)));
    assert.deepEqual(await cypher(`MATCH (e:Entity) WHERE NOT (e)-[:INSTANCE_OF]->() RETURN e.label`), []);
  });

  await test("Hai phiên bản xử lý cùng lúc trong khi đang dựng cộng đồng: không bên nào lỗi", async () => {
    await recordedBuild({ prune: true });
    const pair = [docs.get("Khen thưởng")!, newer];
    for (let round = 0; round < 5; round++) {
      await Promise.all([...pair.map((id) => processSource(id)), recordedBuild()]);
      for (const id of pair) assert.equal(await stateOf(id), null, `vòng ${round}`);
      assert.equal((await db.select().from(conflictFlags)).length, 1, `vòng ${round}`);
    }
    assert.deepEqual(await cypher(`MATCH (e:Entity) WHERE NOT (e)-[:INSTANCE_OF]->() RETURN e.label`), []);
  });

  await test("Đồ thị của hệ thống khác: từ chối dựng, chỉ dọn khi có --prune", async () => {
    const stranger = async (sourceId: string) =>
      replaceSourceGraph(sourceId, [
        { sourceId, chunkId: randomUUID(), relations: [], conflicts: [], entities: [{ label: "Lạ", canonicalLabel: "lạ", type: "ORG", description: "" }] },
      ]);
    for (let i = 0; i < 10; i++) await stranger(randomUUID());
    const before = await published();
    await assert.rejects(recordedBuild(), /--prune/);
    assert.deepEqual(await published(), before);
    await recordedBuild({ prune: true });
    assert.deepEqual((await graphSourceIds()).sort(), [...docs.values(), newer].sort());
  });

  await test("Xoá một tài liệu đúng lúc tài liệu khác nhắc tới cùng khái niệm: không mất liên kết", async () => {
    const mention = (sourceId: string) => ({
      sourceId, chunkId: randomUUID(), relations: [], conflicts: [],
      entities: [{ label: "Đua", canonicalLabel: "đua", type: "CONCEPT", description: "" }],
    });
    let holder = randomUUID();
    await replaceSourceGraph(holder, [mention(holder)]);
    for (let round = 0; round < 60; round++) {
      const next = randomUUID();
      await Promise.all([deleteGraphBySourceId(holder), replaceSourceGraph(next, [mention(next)])]);
      const linked = await cypher(`MATCH (e:Entity {sourceId: $next})-[:INSTANCE_OF]->(c:Concept) RETURN c.key AS key`, { next });
      assert.deepEqual(linked, [{ key: "đua" }], `vòng ${round}`);
      holder = next;
    }
    await deleteGraphBySourceId(holder);
  });

  /* ---------------- retrieval ---------------- */

  const textOf = async (chunkId: string) => (await db.select().from(documentChunks).where(eq(documentChunks.id, chunkId)))[0];

  await test("Vector tạo từ tiêu đề và nội dung, cả khi nạp tài liệu lẫn khi sửa một đoạn", async () => {
    llm.embedded = [];
    const id = await upload("Quy định Xe nâng", documentText("Xe nâng"));
    const [chunkId, other] = await chunkIds(id);
    const contents = [(await textOf(chunkId)).content, (await textOf(other)).content];
    assert.deepEqual(llm.embedded.sort(), contents.map((content) => `Quy định Xe nâng\n${content}`).sort());
    llm.embedded = [];
    await db.update(documentChunks).set({ content: "Xe nâng kiểm định mỗi năm.", embedding: null }).where(eq(documentChunks.id, chunkId));
    await reindexChunk(id, chunkId);
    assert.deepEqual(llm.embedded, ["Quy định Xe nâng\nXe nâng kiểm định mỗi năm."]);
    assert.deepEqual(await listStaleSourceIds(), []);
    await remove(id);
  });

  await test("Tìm từ khoá: thấy ngay điều tiến trình khác vừa sửa, chỉ trong tài liệu được xem và đã xử lý xong", async () => {
    const everything = [...docs.values(), newer];
    const [stock, leave] = [docs.get("Kho vận")!, docs.get("Nghỉ phép")!];
    const found = async (question: string, allowed = everything) => [
      ...new Set((await hybridSearch(question, allowed)).filter((hit) => hit.lexicalHit).map((hit) => hit.sourceId)),
    ];
    assert.equal((await found("quy dinh kho van"))[0], stock);
    assert.deepEqual(await found("máy phát điện"), []);
    const worker = postgres(url.href, { max: 1 });
    const [chunkId] = await chunkIds(leave);
    const { content } = await textOf(chunkId);
    await worker`UPDATE document_chunks SET content = 'Máy phát điện chạy thử mỗi tháng.' WHERE id = ${chunkId}`;
    assert.deepEqual(await found("máy phát điện"), [leave]);
    assert.deepEqual(await found("máy phát điện", [stock]), []);
    await worker`UPDATE sources SET status = 'processing' WHERE id = ${leave}`;
    assert.deepEqual(await found("máy phát điện"), []);
    await worker`UPDATE sources SET status = 'completed' WHERE id = ${leave}`;
    assert.deepEqual(await found("máy phát điện"), [leave]);
    await worker`UPDATE sources SET title = 'Quy định Tàu thuỷ' WHERE id = ${leave}`;
    assert.deepEqual(await found("tàu thuỷ"), [leave]);
    await worker`UPDATE document_chunks SET content = ${content} WHERE id = ${chunkId}`;
    await worker`UPDATE sources SET title = 'Quy định Nghỉ phép' WHERE id = ${leave}`;
    assert.deepEqual([await found("máy phát điện"), await found("tàu thuỷ")], [[], []]);
    await worker.end();
  });

  await test("So sánh, liệt kê: đồ thị chỉ ra đoạn nhắc đến điều được hỏi, chỉ trong tài liệu được xem", async () => {
    const [older, everything] = [docs.get("Khen thưởng")!, [...docs.values(), newer]];
    const naming = async (question: string, allowed: string[]) =>
      (await chunksNaming(question, allowed)).map(({ name, chunkIds: ids }) => [name.trim(), ids.sort()]);
    const both = [...(await chunkIds(older)), ...(await chunkIds(newer))].sort();
    assert.deepEqual(await naming("Hội đồng Khen thưởng được giao những việc gì?", everything), [["hội đồng khen thưởng", both]]);
    assert.deepEqual(await naming("Hội đồng Khen thưởng được giao những việc gì?", [older]), [["hội đồng khen thưởng", (await chunkIds(older)).sort()]]);
    const [first] = await naming("Quy Khen thuong dùng vào những việc gì?", everything);
    assert.equal(first?.[0], "quy khen thuong", "tên viết khác của cùng một khái niệm");
    assert.deepEqual([await naming("Hội đồng làm gì?", everything), await naming("Hội đồng Khen thưởng", [])], [[], []]);
    // "Đơn vị xét khen thưởng còn làm gì?": from the passage found first to the others about that unit.
    const through = async (allowed: string[]) =>
      (await organisationsIn(await chunkIds(older), allowed)).map(({ name, chunkIds: ids }) => [name, ids.sort()]);
    assert.deepEqual(await through(everything), [["hội đồng khen thưởng", both]]);
    assert.deepEqual([await through([older]), await through([])], [[["hội đồng khen thưởng", (await chunkIds(older)).sort()]], []]);
  });

  await test("So sánh, tổng hợp cả văn bản: đọc nguyên văn bản được nêu tên và mục cùng tên trong sổ tay, chỉ trong tài liệu được xem", async () => {
    const [bonus2024, leave] = [docs.get("Khen thưởng")!, docs.get("Nghỉ phép")!];
    const section = (heading: string) => `## ${heading}\n\n${"Người lao động báo trước cho quản lý trực tiếp và lưu hồ sơ đầy đủ. ".repeat(4)}`;
    // The introduction is short, so the first passage holds it and "Điều 5".
    const articles = ["Điều 5. Nghỉ phép năm", "Điều 6. Đồng phục", "Điều 7. Nghỉ phép không lương"].map(section);
    const handbook = await upload("Sổ tay nhân viên", `Dùng cho mọi đơn vị.\n\n${articles.join("\n\n")}\n`);
    const read = async (question: string, allowed = [...docs.values(), handbook]) =>
      (await retrieveContext({ question, allowedSourceIds: allowed })).chunks.map((chunk) => `${chunk.sourceId} ${chunk.chunkIndex}`);
    const whole = (id: string) => [`${id} 0`, `${id} 1`];
    assert.deepEqual(await read("So sánh quy định Khen thưởng với quy định Nghỉ phép."), [...whole(bonus2024), ...whole(leave)]);
    assert.deepEqual(await read("Tóm tắt các quy định về nghỉ phép."), [...whole(leave), `${handbook} 0`, `${handbook} 2`]);
    assert.deepEqual(await read("Tóm tắt các quy định về nghỉ phép.", [leave]), whole(leave));
    for (const wording of ["Công ty quy định gì về nghỉ phép?", "quy dinh nghi phep", "Quy định về NP nói gì?"])
      assert.deepEqual(await read(wording), [...whole(leave), `${handbook} 0`, `${handbook} 2`], wording);
    await remove(handbook);
  });

  await test("Không tạo được vector: câu so sánh dài vẫn tìm ra đoạn, đoạn khớp nhiều đứng trước", async () => {
    const everything = [...docs.values(), newer];
    const question = (n: number) => `So sánh lần ${n} cách toà nhà bảo quản máy phát điện dự phòng, xe tải và cần cẩu ở kho vận`;
    assert.deepEqual(await hybridSearch(question(1), everything), [], "tìm vector còn chạy: khớp vài chữ là chưa đủ");
    llm.vectors = false;
    const found = await hybridSearch(question(2), everything);
    llm.vectors = true;
    assert.equal(found[0]?.sourceId, docs.get("Kho vận"));
  });

  await test("Lọc trùng: bỏ đoạn lặp lại trong cùng tài liệu, giữ hai chi nhánh chỉ khác nhau một con số", () => {
    const passage = (chunkId: string, sourceId: string, amount: number) => ({
      chunkId, sourceId, title: "", score: 0,
      content: `Phụ cấp lưu trú cho mỗi ngày công tác trong nước là ${amount} nghìn đồng, thanh toán theo số ngày thực tế có xác nhận của đơn vị tiếp nhận.`,
    });
    const kept = dropNearDuplicates([passage("1", "hà nội", 320), passage("2", "đà nẵng", 390), passage("3", "hà nội", 320)]);
    assert.deepEqual(kept.map((chunk) => chunk.chunkId), ["1", "2"]);
  });

  await test("Tạo lại vector kiểu cũ: không động đến đồ thị, bỏ qua đoạn vừa sửa, chạy tiếp không tạo lại lần nữa", async () => {
    const id = await upload("Quy định Bảo trì", documentText("Bảo trì"));
    const [chunkId, edited] = await chunkIds(id);
    const [before, known, calls] = [await textOf(chunkId), await knowledgeOf(id), llm.extractions];
    await db.execute(sql`UPDATE document_chunks SET metadata = metadata - 'embeddingModel', embedding = (SELECT embedding FROM document_chunks WHERE source_id = ${newer} LIMIT 1) WHERE source_id = ${id}`);
    assert.deepEqual(await listStaleSourceIds(), [id]);
    const kept = new Map<string, number[]>();
    const saved = { get: (text: string) => kept.get(text), add: (text: string, vector: number[]) => void kept.set(text, vector) };
    const stale = await staleChunks();
    assert.equal(stale.length, 2);
    const { content } = await textOf(edited);
    await db.update(documentChunks).set({ content: "Vừa sửa xong." }).where(eq(documentChunks.id, edited));
    assert.equal(await renewVectors(stale, saved), 1);
    assert.deepEqual(await textOf(chunkId), before);
    await db.update(documentChunks).set({ content }).where(eq(documentChunks.id, edited));
    llm.embedded = [];
    assert.equal(await renewVectors(await staleChunks(), saved), 1);
    assert.deepEqual([llm.embedded, llm.extractions, await staleChunks()], [[], calls, []]);
    assert.deepEqual(await knowledgeOf(id), known);
    await remove(id);
  });

  /* ---------------- clean up ---------------- */

  await cypher(`MATCH (n) DETACH DELETE n`);
  await server.unsafe(`DROP DATABASE ${database} WITH (FORCE)`);
  await rm(folder, { recursive: true });
  print(failures ? `\n${failures} bài thử không đạt` : "\n✓ tất cả bài thử đồ thị đều đạt");
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  print(format(error));
  process.exit(1);
});
