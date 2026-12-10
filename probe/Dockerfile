# Reads the TCP connections of the containers of a stack: ss for those open in the network
# namespace of each, conntrack for all of them with what they carried, the shortest included.
FROM alpine:3.23
RUN apk add --no-cache iproute2-ss conntrack-tools
