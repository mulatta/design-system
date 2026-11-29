{
  lib,
  buildNpmPackage,
  importNpmLock,
  obsidian,
  xvfb-run,
  fonts,
}:
buildNpmPackage {
  pname = "obsidian-e2e";
  version = "0";

  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../flake.nix
      ../package.json
      ../package-lock.json
      ../DESIGN.md
      ../obsidian/theme
      ../obsidian/testbed
      ../obsidian/sequence-plugin/build.ts
      ../obsidian/sequence-plugin/manifest.json
      ../obsidian/sequence-plugin/styles.css
      ../obsidian/sequence-plugin/src
    ];
  };

  npmDeps = importNpmLock {
    package = lib.importJSON ../package.json;
    packageLock = lib.importJSON ../package-lock.json;
  };
  inherit (importNpmLock) npmConfigHook;

  nativeBuildInputs = [
    obsidian
    xvfb-run
  ];

  env = {
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";
    WONGOJI_FONTS = "${fonts}";
  };

  dontNpmBuild = true;

  buildPhase = ''
    runHook preBuild
    export HOME=$TMPDIR/home
    mkdir -p $HOME
    xvfb-run -a -s "-screen 0 3200x2000x24 -dpi 192" bash -c '
      obs() { timeout 300 node obsidian/testbed/obsidian.ts "$@"; }
      obs launch --visible --plugin obsidian/sequence-plugin || exit 1
      status=0
      obs doctor || status=1
      obs sync || status=1
      for scheme in light dark; do
        for device in "" --mobile; do
          obs editcheck --scheme $scheme $device || status=1
          obs pairs --scheme $scheme $device || status=1
          obs joins --scheme $scheme $device || status=1
        done
      done
      obs seqcheck || status=1
      obs stop
      exit $status
    '
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    mkdir -p $out
    cp build/verify/agent/*.json build/verify/agent/obsidian.log $out/
    runHook postInstall
  '';

  meta = {
    description = "Wongoji theme and sequence plugin checked in Obsidian under Xvfb";
    platforms = lib.platforms.linux;
  };
}
