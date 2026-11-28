{
  lib,
  buildNpmPackage,
  importNpmLock,
}:
buildNpmPackage {
  pname = "typecheck";
  version = "0";

  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../package.json
      ../package-lock.json
      ../checks
      ../obsidian/testbed
      ../obsidian/theme/build.ts
      ../obsidian/sequence-plugin/build.ts
    ];
  };

  npmDeps = importNpmLock {
    package = lib.importJSON ../package.json;
    packageLock = lib.importJSON ../package-lock.json;
  };
  inherit (importNpmLock) npmConfigHook;

  dontNpmBuild = true;

  buildPhase = ''
    runHook preBuild
    npm run obsidian:check
    npm run docs:typecheck
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    touch $out
    runHook postInstall
  '';

  meta = {
    description = "Type check of the Obsidian harness and the docs check";
    platforms = lib.platforms.all;
  };
}
