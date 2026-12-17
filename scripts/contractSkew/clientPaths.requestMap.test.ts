import { describe, expect, test } from "vitest";
import { existsSync } from "node:fs";
import { CLIENT_SURFACES, listSurfaceFiles } from "./clientFiles.mjs";
import { FULL_PROJECT_PROGRAM_TIMEOUT_MS } from "../../test-utils/contractSkew/registeredOpeningProof";
import { EVAL_CONTROL, checkControl, controls, currentControlProgram, files, indexedCases, spoof } from "../../test-utils/contractSkew/requestMapControls";

describe("SCRUM-711 native request-map proof controls", () => {
  test("compiler controls leave the production and covered-source inventories unchanged", () => {
    const web = CLIENT_SURFACES.find((surface) => surface.name === "web");
    if (!web) throw new Error("Actual CLI web surface is unavailable");
    // The extended inventory also covers scripts/**/*.ts, the native coverage
    // producer's scope that previously captured deleted picker-proof sources.
    const covered = { ...web, dirs: [...web.dirs, "scripts"] };
    const before = [listSurfaceFiles(process.cwd(), web), listSurfaceFiles(process.cwd(), covered)];
    controls();
    expect([listSurfaceFiles(process.cwd(), web), listSurfaceFiles(process.cwd(), covered)]).toEqual(before);
    expect(files.every((file) => !existsSync(file))).toBe(true);
    expect(existsSync(spoof)).toBe(false);
    const controlProgram = currentControlProgram();
    if (!controlProgram) throw new Error("Virtual compiler controls were not constructed");
    const spoofSource = controlProgram.getSourceFile(spoof);
    if (!spoofSource) throw new Error("Virtual spoof module was not resolved");
    expect(spoofSource.isDeclarationFile).toBe(true);
    expect(controlProgram.isSourceFileDefaultLibrary(spoofSource)).toBe(false);
    expect(controlProgram.getSourceFiles().some((source) => source.fileName.endsWith("lib.es5.d.ts") &&
      controlProgram.isSourceFileDefaultLibrary(source))).toBe(true);
  }, FULL_PROJECT_PROGRAM_TIMEOUT_MS);
  test.each(indexedCases.filter((control) => control.name !== EVAL_CONTROL))("$name preserves proof or refusal", (control) => {
    checkControl(control, controls());
  }, FULL_PROJECT_PROGRAM_TIMEOUT_MS);
});
