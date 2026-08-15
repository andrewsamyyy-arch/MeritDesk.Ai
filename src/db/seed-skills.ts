import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { z } from "zod";
import { db } from "./client";
import { skillDefinitions } from "./schema";
import { SKILL_SCHEMAS, type SupportedSkillName } from "../services/skill-runner/schemas";

const SKILLS_CONTENT_DIR = path.join(process.cwd(), "skills-content");

async function seedSkill(name: SupportedSkillName) {
  const skillMarkdown = fs.readFileSync(path.join(SKILLS_CONTENT_DIR, name, "SKILL.md"), "utf-8");
  const contentHash = crypto.createHash("sha256").update(skillMarkdown).digest("hex");

  const rawSchema = z.toJSONSchema(SKILL_SCHEMAS[name]) as Record<string, unknown>;
  delete rawSchema.$schema;

  await db
    .insert(skillDefinitions)
    .values({
      name,
      version: 1,
      contentHash,
      skillMarkdown,
      outputJsonSchema: rawSchema,
      rolloutStatus: "ga",
      canaryPercentage: 100,
    })
    .onConflictDoNothing();

  console.log(`Seeded ${name} (hash ${contentHash.slice(0, 12)})`);
}

async function main() {
  for (const name of Object.keys(SKILL_SCHEMAS) as SupportedSkillName[]) {
    await seedSkill(name);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
