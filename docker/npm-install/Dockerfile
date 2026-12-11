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
FROM ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl gnupg \
  # NodeSource's apt repository, set up by hand instead of piping their script to bash:
  # apt checks every package against the repository's signing key.
  && mkdir -p /etc/apt/keyrings \
  && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg \
  && echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_24.x nodistro main" > /etc/apt/sources.list.d/nodesource.list \
  && apt-get update \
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
