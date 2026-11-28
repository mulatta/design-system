{
  description = "Wongoji: a design system ruled like korean manuscript paper";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    treefmt-nix.inputs.nixpkgs.follows = "nixpkgs";
    treefmt-nix.url = "github:numtide/treefmt-nix";
  };

  outputs =
    {
      self,
      nixpkgs,
      treefmt-nix,
    }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];

      inherit (nixpkgs) lib;

      eachSystem = lib.genAttrs systems;

      pkgsFor = eachSystem (
        system:
        import nixpkgs {
          inherit system;
          config.allowUnfreePredicate = pkg: lib.getName pkg == "obsidian";
        }
      );

      treefmtEval = eachSystem (
        system: treefmt-nix.lib.evalModule pkgsFor.${system} (import ./nix/treefmt.nix)
      );

      formatter = eachSystem (system: treefmtEval.${system}.config.build.wrapper);

      devShells = eachSystem (system: {
        default = pkgsFor.${system}.callPackage ./nix/devshell.nix {
          inherit (self.packages.${system}) fonts impeccable;
          formatter = formatter.${system};
        };
      });

      packages = eachSystem (system: {
        fonts = pkgsFor.${system}.callPackage ./nix/fonts { };
        impeccable = pkgsFor.${system}.callPackage ./nix/impeccable.nix { };
        obsidian-sequence-plugin = pkgsFor.${system}.callPackage ./nix/obsidian-sequence-plugin.nix { };
        obsidian-theme = pkgsFor.${system}.callPackage ./nix/obsidian-theme.nix {
          inherit (self.packages.${system}) fonts;
        };
      });
    in
    {
      inherit devShells formatter packages;

      checks = eachSystem (
        system:
        {
          devshell-default = devShells.${system}.default;
          formatting = treefmtEval.${system}.config.build.check self;
          docs = pkgsFor.${system}.runCommand "docs-check" {
            nativeBuildInputs = [ pkgsFor.${system}.nodejs ];
          } "node ${self}/checks/docs.ts ${self} > $out";
          typecheck = pkgsFor.${system}.callPackage ./nix/typecheck.nix { };
        }
        // lib.mapAttrs' (name: package: lib.nameValuePair "package-${name}" package) packages.${system}
        // lib.optionalAttrs pkgsFor.${system}.stdenv.hostPlatform.isLinux {
          obsidian-e2e = pkgsFor.${system}.callPackage ./nix/obsidian-e2e.nix {
            inherit (packages.${system}) fonts;
          };
        }
      );
    };
}
