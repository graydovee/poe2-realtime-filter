SHELL := powershell.exe
.SHELLFLAGS := -NoProfile -Command

CARGO_ENV := $$env:PATH = "$$env:USERPROFILE\.cargo\bin;$$env:PATH"

.PHONY: help dev dev-web validate test-web test-rust test-cli test-server test build-web build-cli build bundle

help:
	@Write-Host "PoE2 Realtime Filter Makefile targets:"
	@Write-Host "  make dev            - Launch Tauri desktop dev mode"
	@Write-Host "  make dev-web        - Launch Next.js web dev server (for ?mock=1)"
	@Write-Host "  make validate       - Validate data files and announcements"
	@Write-Host "  make test-web       - Run Node/TS unit tests"
	@Write-Host "  make test-rust      - Run Rust workspace unit tests (--locked)"
	@Write-Host "  make test-cli       - Run poe2rf CLI unit tests (--locked)"
	@Write-Host "  make test-server    - Run Go download server unit tests"
	@Write-Host "  make test           - Run validate + test-web + test-rust"
	@Write-Host "  make build-web      - Build desktop engine and Next.js static export"
	@Write-Host "  make build-cli      - Build desktop engine and poe2rf release binary"
	@Write-Host "  make build          - Build Tauri release binary with embedded frontend"
	@Write-Host "  make bundle         - Build unsigned local NSIS installer"

dev:
	@$(CARGO_ENV); npm run tauri -- dev

dev-web:
	@npm run dev

validate:
	@npm run validate:data

test-web:
	@npm test

test-rust:
	@$(CARGO_ENV); cargo test --workspace --locked

test-cli:
	@$(CARGO_ENV); cargo test -p poe2rf --locked

test-server:
	@Push-Location server; try { go test -v ./... } finally { Pop-Location }

test: validate test-web test-rust

build-web:
	@npm run build:desktop-web

build-cli:
	@npm run build:engine
	@$(CARGO_ENV); cargo build --release -p poe2rf --locked

build:
	@$(CARGO_ENV); npm run tauri -- build --no-bundle -- --locked

bundle:
	@$(CARGO_ENV); npm run tauri -- build --ci --no-sign -- --locked
