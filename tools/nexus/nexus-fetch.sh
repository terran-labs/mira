#!/bin/bash
# nexus-fetch.sh <bundle>: take the refs of a bundle pushed from the host. Prints each and its hash.
set -eu
git -C "$HOME/mira" fetch -q "$1" '+refs/*:refs/*'
git bundle list-heads "$1" | sed 's#refs/remotes/##'
