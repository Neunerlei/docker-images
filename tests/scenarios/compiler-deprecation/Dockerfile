# Build-time scenario: built ON TOP of the image under test.
#
# One build step that compiles from source with the image's compiler —
# offline, so the suite needs no package index. The directory name plays the
# part a compiled package's name plays in a real build: the compiler wrapper
# records the calling process's working directory as the package.
ARG BASE
FROM ${BASE}

RUN mkdir /tmp/nl-compiled-package \
    && printf 'int main(void){return 0;}\n' > /tmp/nl-compiled-package/probe.c \
    && cd /tmp/nl-compiled-package \
    && gcc probe.c -o probe
