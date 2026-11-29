# Install test: a clean Ubuntu server installs the published CLI from npm
# and runs a workflow. Nothing from this repo is copied in except check.sh.
#
#   docker build -t tipeline-npm-install docker/npm-install
#   docker run --rm tipeline-npm-install            # latest on npm
#   docker run --rm -e TIPELINE_VERSION=0.1.0 tipeline-npm-install
#   docker run --rm -v tipeline-npm-cache:/home/tipeline/.npm tipeline-npm-install
#     (keeps the npm download cache between runs on a slow network)
#
# No build-essential/python on purpose: a native module without a prebuilt
# binary for this platform fails the install, as it would on a bare server.
FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl gnupg \
  && curl -fsSL https://deb.nodesource.com/setup_24.x | bash - \
  && apt-get install -y --no-install-recommends nodejs \
  && rm -rf /var/lib/apt/lists/*

# Run as a normal user with a user-level npm prefix, like a real server login.
RUN useradd -m tipeline
USER tipeline
WORKDIR /home/tipeline
ENV NPM_CONFIG_PREFIX=/home/tipeline/.npm-global
ENV PATH=/home/tipeline/.npm-global/bin:$PATH
# Docker Desktop's network drops connections when npm opens many at once
# (ECONNRESET over ~1,500 tarballs); fewer sockets + retries keep it steady.
ENV NPM_CONFIG_MAXSOCKETS=6
ENV NPM_CONFIG_FETCH_RETRIES=5

COPY --chown=tipeline check.sh /home/tipeline/check.sh
CMD ["bash", "/home/tipeline/check.sh"]
