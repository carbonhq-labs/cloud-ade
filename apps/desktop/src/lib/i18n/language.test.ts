import { afterEach, expect, it } from "vitest";
import { groupLabel } from "../tools";
import { dateFormatter, deviceLanguage, language, languages, setLanguage, translate, type Language } from "./index";

const catalogs = import.meta.glob<Record<string, string>>("./catalogs/*.json", { eager: true, import: "default" });

afterEach(async () => { await setLanguage("en", false); });

it.each([
  ["fr-CA", "fr"], ["de_AT", "de"], ["it-CH", "it"], ["es-419", "es"], ["pt", "pt-PT"],
  ["pt-PT", "pt-PT"], ["ja-JP", "ja"], ["zh", "zh-Hans"], ["zh-SG", "zh-Hans"],
  ["zh-Hans-TW", "zh-Hans"], ["zh-TW", undefined], ["zh-HK", undefined], ["zh-Hant-CN", undefined],
  ["en-GB", undefined], ["ko-KR", undefined], ["", undefined], ["not a tag", undefined],
])("offers a supported alternative for %s", (tag, result) => {
  expect(deviceLanguage(tag)).toBe(result);
});

it("ships the same messages and arguments for every language", () => {
  const keys = Object.keys(catalogs["./catalogs/fr.json"]).sort();
  const slots = (text: string) => text.match(/\{\{\d+\}\}/g)?.sort().join() ?? "";
  const codes = Object.keys(languages).filter(code => code !== "en");
  expect(Object.keys(catalogs).sort()).toEqual(codes.map(code => `./catalogs/${code}.json`).sort());
  for (const [file, messages] of Object.entries(catalogs)) {
    expect(Object.keys(messages).sort(), file).toEqual(keys);
    expect(keys.filter(key => !messages[key].trim() || slots(messages[key]) !== slots(key)), file).toEqual([]);
  }
});

it("uses the last choice and leaves values and missing messages untouched", async () => {
  await Promise.all([setLanguage("ja", false), setLanguage("fr", false)]);
  expect(language()).toBe("fr");
  expect(translate("Settings")).toBe("Paramètres");
  expect(translate("Run on, {{0}}", "Settings $& {{0}}")).toBe("Exécuter sur Settings $& {{0}}");
  expect(translate("A new message")).toBe("A new message");
  expect(translate("constructor")).toBe("constructor");
  for (const code of Object.keys(languages) as Language[]) {
    expect(await setLanguage(code, false)).toBe(true);
    expect(translate("Language") === "Language").toBe(code === "en");
  }
});

it("translates composer actions without changing usernames, shortcuts or addresses", async () => {
  const username = "Sam $& {{0}}";
  const saved = "Use saved password for {{0}}";
  const steer = "Steer this turn · {{0}} queues it for after";
  await setLanguage("fr", false);
  expect(translate(saved, username)).toBe(`Utiliser le mot de passe enregistré pour ${username}`);
  expect(translate(steer, "⌘⏎")).toBe("Guider le tour en cours · ⌘⏎ pour envoyer le message après ce tour");
  expect(translate("Discard recording")).toBe("Supprimer l’enregistrement");
  expect(translate("localhost:")).toBe("localhost:");
  await setLanguage("en", false);
  expect(translate(saved, username)).toBe(`Use saved password for ${username}`);
  expect(translate(steer, "⌘⏎")).toBe("Steer this turn · ⌘⏎ queues it for after");
});

it("switches date and activity labels back to the original English formats", async () => {
  const format = dateFormatter("en-US", { month: "long" });
  const date = new Date(2026, 0, 10);
  expect(format(date)).toBe("January");
  await setLanguage("fr", false);
  expect(format(date)).toBe("janvier");
  expect(groupLabel("Read", 3, false)).toBe("3 fichiers lus");
  await setLanguage("ja", false);
  expect(groupLabel("Bash", 2, true)).toBe("2 件のコマンドを実行中");
  await setLanguage("en", false);
  expect(format(date)).toBe("January");
  expect(groupLabel("Read", 3, false)).toBe("Read 3 files");
  expect(groupLabel("monitor", 2, true)).toBe("Watching 2 commands");
});
