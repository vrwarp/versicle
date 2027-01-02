#!/bin/bash
set -e

# Help / LLM Documentation
if [[ "$1" == "--help" ]]; then
  echo "VERIFICATION TOOL DOCUMENTATION (LLM.TXT FORMAT)"
  echo "================================================"
  echo ""
  echo "Purpose:"
  echo "  This script runs the full end-to-end verification suite for the Versicle application."
  echo "  It encapsulates the environment in a Docker container to ensure consistent results."
  echo ""
  echo "Usage:"
  echo "  ./run_verification.sh [arguments]"
  echo ""
  echo "How it works:"
  echo "  1. Builds a Docker image ('versicle-verify') using 'Dockerfile.verification'"
  echo "     (npm ci, VITE_E2E=true npm run build, Playwright browsers preinstalled)."
  echo "  2. Runs a container (--ipc=host, screenshots dir mounted) which:"
  echo "     a. Starts the app in preview mode ('npm run preview')."
  echo "     b. Waits for the app to become available at http://localhost:5173."
  echo "     c. Executes 'npx playwright test' with the provided arguments."
  echo ""
  echo "Arguments:"
  echo "  Apart from --logs/--probe (handled here), all arguments are forwarded"
  echo "  directly to 'npx playwright test' inside the container. The suite is"
  echo "  TypeScript Playwright specs in verification/*.spec.ts (there is no"
  echo "  Python/pytest runner). Projects: desktop, tablet,"
  echo "  mobile (Chromium), webkit-desktop, ..., firefox-mobile"
  echo "  (playwright.config.ts). With no --project argument, desktop and"
  echo "  mobile are run. Tests run in parallel (3 workers; the webkit"
  echo "  project runs one test at a time) - see playwright.config.ts."
  echo ""
  echo "Common Arguments & Examples:"
  echo "  - Run all tests (desktop + mobile projects):"
  echo "      ./run_verification.sh"
  echo ""
  echo "  - Run a specific test file:"
  echo "      ./run_verification.sh verification/test_journey_library.spec.ts"
  echo ""
  echo "  - Run a single project:"
  echo "      ./run_verification.sh --project=webkit-desktop"
  echo ""
  echo "  - Run tests matching a title (playwright --grep):"
  echo "      ./run_verification.sh --grep 'search'"
  echo ""
  echo "  - Disable parallel execution (useful for debugging):"
  echo "      ./run_verification.sh --workers=1"
  echo ""
  echo "  - Enable verbose page/console logs (sets DEBUG_PAGE_LOGS=1 in container):"
  echo "      ./run_verification.sh --logs"
  echo "      ./run_verification.sh --logs verification/test_journey_library.spec.ts"
  echo ""
  echo "  - Enable the IndexedDB/event-loop hang probe (sets TTS_IDB_PROBE=1):"
  echo "      ./run_verification.sh --probe verification/test_tts_queue.spec.ts"
  echo ""
  echo "Artifacts:"
  echo "  - Screenshots and test artifacts are saved to 'verification/screenshots'."
  echo "  - This directory is mounted from the host, so artifacts persist after the run."
  echo ""
  echo "Notes for Agents:"
  echo "  - If you are Jules (or docker needs root), use the 'jules_run_verification.sh' wrapper."
  echo "  - If the build fails, check 'Dockerfile.verification' or recent code changes."
  echo "  - Tests run against a production-like build (Vite preview), not the dev server."
  echo "  - TESTING.md (repo root) is the canonical testing document."
  exit 0
fi

# Parse flags before passing remainder to playwright
DEBUG_ENV=""
PASSTHROUGH_ARGS=()
HAS_PROJECT=false
for arg in "$@"; do
  if [[ "$arg" == "--logs" ]]; then
    DEBUG_ENV="$DEBUG_ENV -e DEBUG_PAGE_LOGS=1"
  elif [[ "$arg" == "--probe" ]]; then
    # Enable the IndexedDB / event-loop probe (verification/_idb_probe.js) and dump
    # its summary per test. Used to diagnose WebKit TTS hangs.
    DEBUG_ENV="$DEBUG_ENV -e TTS_IDB_PROBE=1"
  else
    PASSTHROUGH_ARGS+=("$arg")
    if [[ "$arg" == --project* ]] || [[ "$arg" == -p ]]; then
      HAS_PROJECT=true
    fi
  fi
done

if [[ "$HAS_PROJECT" == false ]]; then
  echo "No project specified — defaulting to desktop and mobile projects."
  PASSTHROUGH_ARGS+=("--project=desktop" "--project=mobile")
fi

# Parallelism is configured in playwright.config.ts: 3 workers, with the webkit
# project capped per-project (parallel WebKit instances contend for CPU/IO and
# flake the timing-sensitive TTS journeys). Passing --workers here would
# override it for every project in the run, so none is appended.

# Build the test image
docker build -t versicle-verify -f Dockerfile.verification .

# Create host directories for persisted artifacts if they don't exist
mkdir -p verification/screenshots
mkdir -p test-results

# Run the verification container and capture exit code. `set -e` would exit on a
# failing `docker run` before the status was recorded, so capture it explicitly.
echo "🏃 Running verification tests..."
# We mount the screenshots directory to persist artifacts.
# --ipc=host: Playwright's recommended setting for browsers in Docker. The default
#   64MB /dev/shm starves the browser's shared memory and causes renderer "Page
#   crashed" failures (notably in WebKit on long, memory-heavy journeys).
# test-results/ is mounted too so Playwright traces (trace: 'on-first-retry')
# and failure context survive the container — CI uploads them on failure.
EXIT_CODE=0
docker run --rm \
  --ipc=host \
  -v "$(pwd)/verification/screenshots:/app/verification/screenshots" \
  -v "$(pwd)/test-results:/app/test-results" \
  -e BASE_URL=http://localhost:5173 \
  -e CI=1 \
  $DEBUG_ENV \
  versicle-verify "${PASSTHROUGH_ARGS[@]}" || EXIT_CODE=$?

# Echo it for visibility
echo "🏁 Verification tests completed with exit code: $EXIT_CODE"

# Exit with the same code
exit $EXIT_CODE
