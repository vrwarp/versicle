#!/bin/bash
set -e

# 0. A silent sound card for Firefox (Dockerfile.verification)
pulseaudio -n -D --exit-idle-time=-1 --load=module-native-protocol-unix --load=module-null-sink

# 1. Start the Preview Server in the Background
echo "🚀 Starting Vite Preview Server..."
npm run preview -- --port 5173 --host &
PID=$!

# 2. Wait for the Server to be Ready
echo "⏳ Waiting for application to be ready at http://localhost:5173..."
RETRIES=30
for i in $(seq 1 $RETRIES); do
    if curl -s http://localhost:5173 > /dev/null; then
        echo "✅ Application is ready!"
        break
    fi
    if [ "$i" -eq "$RETRIES" ]; then
        echo "❌ Timeout waiting for application to start."
        kill $PID
        exit 1
    fi
    sleep 1
done

# 3. Run Verification Tests
echo "🧪 Running verification suite..."
# We pass all arguments ($@) to the playwright test runner.
# `set -e` would exit right here on a failing run, skipping the cleanup and
# the exit-code report below, so capture the status explicitly.
EXIT_CODE=0
npx playwright test "$@" || EXIT_CODE=$?

# 4. Cleanup and Exit
echo "🏁 Tests finished with exit code $EXIT_CODE"
kill $PID
exit $EXIT_CODE
