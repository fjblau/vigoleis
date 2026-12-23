import { pathToFileURL } from "node:url";
import { createClient } from "@sanity/client";

const intro = "Diese Website widmet sich dem Leben und Werk von Albert Vigoleis Thelen, informiert über neue Entwicklungen, Neuerscheinungen und den Stand der Forschung.";
const newsSlug = "das-thelen-schaufenster-existiert-nicht-mehr";
const newsTitle = "Das Thelen-Schaufenster existiert nicht mehr.";
const newsBodyStart = "Die Raritäten können aber";

const blockText = (block) => block?.children?.map((span) => span.text).join("") ?? "";
const isBlank = (block) => block?._type === "block" &&
  block.children?.every((span) => span._type === "span" && !span.text.trim());

function check(condition, message) {
  if (!condition) throw new Error(message);
}

export function editorialPatches({ settings, biography, news }) {
  const patches = [];
  const secondParagraph = settings?.introText?.[1];
  check(blockText(secondParagraph).startsWith("Diese Website widmet sich dem Leben und Werk von Albert Vigoleis Thelen"), "Unexpected homepage intro paragraph");
  if (blockText(secondParagraph) !== intro) {
    const [span] = secondParagraph.children;
    patches.push([settings, { "introText[1].children": [{ ...span, text: intro, marks: [] }] }]);
  }

  const timeline = biography?.timeline ?? [];
  const timelineFields = {};
  function entryText(index) {
    const entry = timeline[index];
    check(entry?._key && Array.isArray(entry.text), "Expected a biography entry with text");
    return [`timeline[_key == ${JSON.stringify(entry._key)}].text`, entry.text];
  }
  for (const [year, precedingYear] of [["1990", "1989"], ["1997", "1992"]]) {
    const index = timeline.findIndex((entry) => entry.period === year);
    check(timeline[index - 1]?.period === precedingYear, `Unexpected entry before ${year}`);
    const [path, blocks] = entryText(index - 1);
    if (isBlank(blocks.at(-1))) timelineFields[path] = blocks.slice(0, -1);
  }

  const [path, blocks] = entryText(timeline.findIndex((entry) => entry.period === "2026"));
  const dictionaryIndex = blocks.findIndex((block) => blockText(block).includes("Thelen-Wörterbuch"));
  const dictionary = blocks[dictionaryIndex];
  const lastLine = blocks[dictionaryIndex + 1];
  check(dictionary && (blockText(lastLine).startsWith("Thelens Sonderwortschatz") || blockText(dictionary).includes("\nThelens Sonderwortschatz")), "Unexpected 2026 dictionary entry");
  if (blockText(lastLine).startsWith("Thelens Sonderwortschatz")) {
    const firstSpan = lastLine.children[0];
    timelineFields[path] = [
      ...blocks.slice(0, dictionaryIndex),
      {
        ...dictionary,
        markDefs: [...(dictionary.markDefs ?? []), ...(lastLine.markDefs ?? [])],
        children: [...dictionary.children, { ...firstSpan, text: `\n${firstSpan.text}` }, ...lastLine.children.slice(1)],
      },
      ...blocks.slice(dictionaryIndex + 2),
    ];
  }
  if (Object.keys(timelineFields).length) patches.push([biography, timelineFields]);

  const firstBlock = news?.content?.[0];
  const firstSpan = firstBlock?.children?.[0];
  check(news?.title === newsTitle && firstSpan, "Unexpected news article");
  const prefix = `${newsTitle} `;
  const firstText = firstSpan.text.startsWith(prefix) ? firstSpan.text.slice(prefix.length) : firstSpan.text;
  const excerpt = [firstText, ...firstBlock.children.slice(1).map((span) => span.text)].join("").trim();
  check(excerpt.startsWith(newsBodyStart), "Unexpected opening of the news article");
  const newsFields = {};
  if (firstText !== firstSpan.text) newsFields["content[0].children[0].text"] = firstText;
  if (news.excerpt === newsTitle) newsFields.excerpt = excerpt;
  if (Object.keys(newsFields).length) patches.push([news, newsFields]);

  return patches;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const projectId = process.env.NEXT_PUBLIC_SANITY_PROJECT_ID;
  const dataset = process.env.NEXT_PUBLIC_SANITY_DATASET;
  const token = apply ? process.env.SANITY_API_WRITE_TOKEN : process.env.SANITY_API_READ_TOKEN;
  check(projectId && dataset && token, "Load your Sanity project environment before running this migration");
  const client = createClient({ projectId, dataset, token, apiVersion: "2025-02-19", perspective: "published", useCdn: false });
  const docs = await client.fetch(`{
    "settings": *[_type == "settings"][0]{_id, _rev, introText},
    "biography": *[_type == "biography"][0]{_id, _rev, timeline},
    "news": *[_type == "post" && slug.current == $newsSlug][0]{_id, _rev, title, excerpt, content}
  }`, { newsSlug });
  const patches = editorialPatches(docs);
  if (!patches.length) return console.log("No editorial changes needed.");
  console.log(`${dataset}: ${patches.map(([doc, fields]) => `${doc._id} (${Object.keys(fields).join(", ")})`).join("; ")}`);
  if (!apply) return console.log("Dry run only; no content changed.");

  const transaction = client.transaction();
  for (const [doc, fields] of patches) {
    transaction.patch(doc._id, (patch) => patch.ifRevisionId(doc._rev).set(fields));
  }
  await transaction.commit();
  console.log("Editorial updates published.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
