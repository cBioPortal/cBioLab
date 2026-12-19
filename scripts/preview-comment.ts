// The pull-request comment .github/workflows/preview.yml posts once a Vercel preview is ready:
// the preview's address, and a link straight to the page the body's `## Preview` section names.
//
//   node scripts/preview-comment.ts <vercel-deploy-stdout-file> <pr-body-file> <head-sha> [<vercel-project>]
//
// prints the comment's markdown. The workflow finds the comment again by PREVIEW_MARKER and, with a
// project, previewProjectMarker(project): one comment per Vercel project.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PREVIEW_MARKER = "<!-- preview-deployment -->";

export const previewProjectMarker = (project: string) => `<!-- preview-project: ${project} -->`;

const withScheme = (url: string) => (/^https?:\/\//.test(url) ? url : `https://${url}`).replace(/\/+$/, "");

function jsonDeploymentUrl(text: string): string | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  try {
    const doc = JSON.parse(text.slice(start, text.lastIndexOf("}") + 1));
    const url = doc?.deployment?.url ?? doc?.url;
    return typeof url === "string" && url ? withScheme(url) : null;
  } catch {
    return null;
  }
}

/** The deployment's URL from what `vercel deploy` wrote to stdout: the bare URL, or a JSON document. */
export function deploymentUrlFrom(stdout: string): string {
  const fromJson = jsonDeploymentUrl(stdout);
  if (fromJson) return fromJson;
  const url = stdout.match(/https:\/\/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.vercel\.app\b/)?.[0];
  if (url) return url;
  throw new Error(`No deployment URL found in the output of vercel deploy: ${JSON.stringify(stdout.slice(0, 500))}`);
}

// "## Preview", alone or followed on the same line by its path ("## Preview `/lab`"); never "## Previews"
// or "## Preview deployment notes".
const PREVIEW_HEADING = /^##[ \t]+preview[ \t]*:?[ \t]*((?:`.*)?)$/i;
const SECTION_END = /^#{1,2}[ \t]/;

/** The page path in the body's `## Preview` section: its first inline-code span that is a path on this site. */
export function previewPath(body: string | null | undefined): string | null {
  if (!body) return null;
  const lines = body.split(/\r?\n/);
  const at = lines.findIndex((l) => PREVIEW_HEADING.test(l));
  if (at < 0) return null;
  const section = [lines[at].match(PREVIEW_HEADING)![1]];
  for (const line of lines.slice(at + 1)) {
    if (SECTION_END.test(line)) break;
    section.push(line);
  }
  for (const [, span] of section.join("\n").matchAll(/`([^`\n]+)`/g)) {
    if (span.startsWith("/") && !/^\/[/\\]/.test(span) && !/\s/.test(span)) return span;
  }
  return null;
}

/** The deployment's URL with the path, refused if the path would leave the deployment. */
export function previewLink(deploymentUrl: string, path: string): string {
  if (!path.startsWith("/")) throw new Error(`A preview path starts with "/": ${path}`);
  const base = new URL(withScheme(deploymentUrl));
  const link = new URL(path, base);
  if (link.origin !== base.origin) throw new Error(`The preview path ${path} leaves ${base.origin}`);
  return link.href.replaceAll("(", "%28").replaceAll(")", "%29");
}

export function previewComment({ deploymentUrl, sha, path, project }: { deploymentUrl: string; sha: string; path: string | null; project?: string }): string {
  let link: string | null = null;
  if (path) {
    try {
      link = previewLink(deploymentUrl, path);
    } catch {
      link = null;
    }
  }
  const lines = [
    PREVIEW_MARKER,
    ...(project ? [previewProjectMarker(project)] : []),
    `**Preview**${project ? ` on ${project}` : ""} of ${sha.slice(0, 7)}: ${deploymentUrl}`,
    "",
    link
      ? `Open the page to review: [\`${path}\`](${link})`
      : "For a link straight to the page to review, name its path in inline code under a `## Preview` heading in the description (e.g. `` `/lab?tab=explore&study=…` ``); the next deploy links it.",
    "",
    "Rebuilt on every push while the `preview-deployment` label stays.",
  ];
  return lines.join("\n") + "\n";
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [deployOut, bodyFile, sha, project] = process.argv.slice(2);
  if (!deployOut || !bodyFile || !sha) {
    console.error("usage: node scripts/preview-comment.ts <vercel-deploy-stdout-file> <pr-body-file> <head-sha> [<vercel-project>]");
    process.exit(2);
  }
  const deploymentUrl = deploymentUrlFrom(readFileSync(deployOut, "utf8"));
  process.stdout.write(previewComment({ deploymentUrl, sha, project, path: previewPath(readFileSync(bodyFile, "utf8")) }));
}
