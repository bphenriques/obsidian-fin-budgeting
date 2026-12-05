{
  description = "Fin Budgeting: an Obsidian plugin for recurring budgets in markdown tables, and the fin CLI";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs, ... }:
    let
      forAllSystems = f: nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" "aarch64-darwin" ] (system: f nixpkgs.legacyPackages.${system});
      src = nixpkgs.lib.fileset.toSource {
        root = ./.;
        fileset = nixpkgs.lib.fileset.unions [ ./src ./fixtures ];
      };
    in
    {
      # The CLI needs only its own modules and Node built-ins, so nixpkgs' esbuild bundles it without the npm lockfile.
      packages = forAllSystems (pkgs: {
        default = pkgs.stdenvNoCC.mkDerivation {
          pname = "fin";
          version = (builtins.fromJSON (builtins.readFile ./manifest.json)).version;
          inherit src;
          nativeBuildInputs = [ pkgs.esbuild pkgs.makeWrapper ];
          buildPhase = "esbuild src/cli.ts --bundle --platform=node --format=esm --outfile=fin.mjs";
          installPhase = ''
            install -Dm444 fin.mjs $out/lib/fin.mjs
            makeWrapper ${pkgs.lib.getExe pkgs.nodejs} $out/bin/fin --add-flags $out/lib/fin.mjs
          '';
          meta.mainProgram = "fin";
        };
      });

      checks = forAllSystems (pkgs: {
        default = pkgs.runCommand "fin-tests" { nativeBuildInputs = [ pkgs.nodejs ]; } ''
          cp -r ${src}/. . && chmod -R u+w .
          node --test src/*.test.ts && touch $out
        '';
        cli = pkgs.runCommand "fin-cli-smoke" { } ''
          ${pkgs.lib.getExe self.packages.${pkgs.stdenv.hostPlatform.system}.default} summary --dir ${src}/fixtures | grep -q Unallocated && touch $out
        '';
      });

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell { packages = [ pkgs.nodejs ]; };
      });
    };
}
