#!/bin/sh
# Runs one browser test in the Playwright image. Example (test server):
#   CANVAS_URL=https://canvas.example.edu CONNECTOR_URL=https://pacport.example.edu COURSE_ID=1 \
#   INSTRUCTOR_LOGIN=teacher@example.edu STUDENT_LOGIN=student1@example.edu \
#   ADMIN_FILE=~/instructor-password.txt STUDENTS_FILE=~/student-password.txt \
#   ADD_HOSTS="canvas.example.edu pacport.example.edu pac-client.example.org pac-operator.example.org" ./run.sh student.mjs
# ADD_HOSTS maps names to 127.0.0.1, for running on the server that hosts them.
# The password files hold a line like "password: ..." (or "Password for all: ..."). Screenshots go to ./shots.
set -eu
cd "$(dirname "$0")"
[ -d node_modules/playwright ] || docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD:/work" -w /work mcr.microsoft.com/playwright:v1.66.1-noble npm i -s --no-save playwright@1.66.1
rm -rf shots
HOSTS=""; for h in ${ADD_HOSTS:-}; do HOSTS="$HOSTS --add-host $h:127.0.0.1"; done
docker run --rm --user "$(id -u):$(id -g)" --network host $HOSTS -e HOME=/tmp \
  -e CANVAS_URL -e CONNECTOR_URL -e COURSE_ID -e INSTRUCTOR_LOGIN -e STUDENT_LOGIN -e SYNC \
  -v "$PWD:/work" -v "$ADMIN_FILE:/secrets/canvas-admin.txt:ro" -v "$STUDENTS_FILE:/secrets/students.txt:ro" \
  -w /work mcr.microsoft.com/playwright:v1.66.1-noble node "$@"
