// fetch.mjs — lấy số liệu công khai từ GitHub GraphQL API.
//
// Cần biến môi trường GITHUB_TOKEN (hoặc GH_TOKEN). Không có token thì in
// thông báo rồi thoát mã 0 — render.mjs vẫn dựng được thẻ bằng dữ liệu mẫu
// và mọi thẻ có số liệu sẽ mang nhãn "Sample data".
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(
  (await import("node:fs")).readFileSync(join(here, "config.json"), "utf8")
);

const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
const outFile = join(here, "data", "github.json");
mkdirSync(join(here, "data"), { recursive: true });

if (!token) {
  console.log(
    "Không có GITHUB_TOKEN — bỏ qua bước lấy số liệu. " +
      "render.mjs sẽ dùng dữ liệu mẫu và mọi thẻ số liệu mang nhãn 'Sample data'."
  );
  writeFileSync(outFile, JSON.stringify({ sample: true, fetchedAt: null }, null, 2));
  process.exit(0);
}

const QUERY = `
query($login: String!) {
  user(login: $login) {
    login
    name
    followers { totalCount }
    contributionsCollection {
      totalCommitContributions
      totalPullRequestContributions
      totalIssueContributions
      restrictedContributionsCount
      contributionCalendar {
        totalContributions
        weeks {
          contributionDays {
            date
            contributionCount
            contributionLevel
          }
        }
      }
    }
    pullRequests(states: MERGED) { totalCount }
    issues { totalCount }
    repositories(
      first: 100
      ownerAffiliations: OWNER
      privacy: PUBLIC
      orderBy: { field: PUSHED_AT, direction: DESC }
    ) {
      totalCount
      nodes {
        name
        url
        description
        stargazerCount
        isFork
        diskUsage
        primaryLanguage { name }
        languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
          edges { size node { name color } }
        }
        defaultBranchRef {
          target {
            ... on Commit {
              history(first: 1) {
                nodes { messageHeadline committedDate }
              }
            }
          }
        }
      }
    }
  }
}`;

const res = await fetch("https://api.github.com/graphql", {
  method: "POST",
  headers: {
    Authorization: `bearer ${token}`,
    "Content-Type": "application/json",
    "User-Agent": "profile-cards",
  },
  body: JSON.stringify({ query: QUERY, variables: { login: config.username } }),
});

if (!res.ok) {
  console.error(`GitHub API trả ${res.status}: ${await res.text()}`);
  process.exit(1);
}

const body = await res.json();
if (body.errors) {
  console.error("GitHub GraphQL lỗi:", body.errors.map((e) => e.message).join("; "));
  process.exit(1);
}

const u = body.data.user;
const cal = u.contributionsCollection.contributionCalendar;

// Ngày trong tuần đang chạy (tuần cuối có thể còn ngày tương lai, count = 0).
const days = cal.weeks.flatMap((w) => w.contributionDays);

// Chuỗi ngày dài nhất và chuỗi hiện tại, tính trên dữ liệu thật.
let longest = { len: 0, start: null, end: null };
let cur = { len: 0, start: null, end: null };
for (const d of days) {
  if (d.contributionCount > 0) {
    if (cur.len === 0) cur.start = d.date;
    cur.len += 1;
    cur.end = d.date;
    if (cur.len > longest.len) longest = { ...cur };
  } else {
    cur = { len: 0, start: null, end: null };
  }
}
const today = new Date().toISOString().slice(0, 10);
const currentStreak =
  cur.end === today || cur.end === days.filter((d) => d.date <= today).at(-1)?.date
    ? cur.len
    : 0;

const repos = u.repositories.nodes.filter((r) => !r.isFork && r.diskUsage > 0);

const langAgg = new Map();
for (const r of repos) {
  for (const e of r.languages.edges) {
    langAgg.set(e.node.name, (langAgg.get(e.node.name) || 0) + e.size);
  }
}
const langTotal = [...langAgg.values()].reduce((a, b) => a + b, 0) || 1;
const languages = [...langAgg.entries()]
  .map(([name, size]) => ({
    name,
    size,
    percent: (size / langTotal) * 100,
    color:
      repos
        .flatMap((r) => r.languages.edges)
        .find((e) => e.node.name === name)?.node.color || "#8b949e",
  }))
  .sort((a, b) => b.size - a.size);

const data = {
  sample: false,
  fetchedAt: new Date().toISOString(),
  login: u.login,
  followers: u.followers.totalCount,
  commits: u.contributionsCollection.totalCommitContributions,
  prs: u.contributionsCollection.totalPullRequestContributions,
  issues: u.contributionsCollection.totalIssueContributions,
  mergedPrs: u.pullRequests.totalCount,
  openIssues: u.issues.totalCount,
  stars: repos.reduce((a, r) => a + r.stargazerCount, 0),
  repos: repos.length,
  totalContributions: cal.totalContributions,
  streak: { current: currentStreak, longest: longest.len, longestStart: longest.start, longestEnd: longest.end },
  calendar: days.map((d) => ({
    date: d.date,
    count: d.contributionCount,
    level: d.contributionLevel,
  })),
  languages,
  recent: repos.slice(0, 8).map((r) => ({
    name: r.name,
    url: r.url,
    description: r.description || "",
    language: r.primaryLanguage?.name || null,
    sizeKb: r.diskUsage,
    pushed: r.defaultBranchRef?.target?.history?.nodes?.[0]?.committedDate || null,
    headline: r.defaultBranchRef?.target?.history?.nodes?.[0]?.messageHeadline || "",
  })),
};

writeFileSync(outFile, JSON.stringify(data, null, 2));
console.log(
  `Đã lấy số liệu: ${data.totalContributions} đóng góp, ${data.commits} commit, ` +
    `${data.repos} kho, chuỗi dài nhất ${data.streak.longest} ngày → ${outFile}`
);
