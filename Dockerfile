# PortMaster website + game import/management server, packaged for NAS / self-hosting.
#
# The image contains only the website itself (a few tens of MB). The large game
# source (PortMaster-New/ports, ~46 GB) is NOT bundled - mount it at runtime to
# enable the full 1500+ port list and the import feature:
#   -v /path/to/PortMaster-New/ports:/app/PortMaster-New/ports:ro
# Without it the site still works from the bundled static index (235 ports).
#
# Base is Alpine (pulls fast) with Node from apk; npm deps from npmmirror.
FROM alpine:3.20

RUN sed -i 's/dl-cdn.alpinelinux.org/mirrors.aliyun.com/g' /etc/apk/repositories \
 && apk add --no-cache nodejs npm ca-certificates

ENV NODE_ENV=production
WORKDIR /app/PortMaster-Website

# ssh2 works in pure-JS mode; --ignore-scripts avoids native build tools.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --registry=https://registry.npmmirror.com \
 || npm install --omit=dev --ignore-scripts --registry=https://registry.npmmirror.com

COPY serve.js ./
COPY docs ./docs
COPY devices.json ports.json news.json ./
COPY default.jpg no.image.png logo.svg favicon.ico ./

# The game source mount point is created by Docker on `-v` at runtime. Leaving
# it absent lets the server fall back to the bundled static index when unmounted.
EXPOSE 8080
CMD ["node", "serve.js", "8080"]
