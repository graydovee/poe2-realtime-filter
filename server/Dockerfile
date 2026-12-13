FROM --platform=$BUILDPLATFORM harbor.graydove.cn/library/golang:1.23-alpine AS builder
ARG TARGETOS
ARG TARGETARCH
WORKDIR /src
ENV GOPROXY=https://goproxy.cn,direct
COPY go.mod ./
COPY . .
RUN --mount=type=cache,target=/root/.cache/go-build \
    --mount=type=cache,target=/go/pkg/mod \
    CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build -trimpath -ldflags="-s -w" -o /out/download-server .

FROM harbor.graydove.cn/library/alpine:3.20
RUN --mount=type=cache,target=/var/cache/apk \
    apk add --no-cache ca-certificates tzdata
USER 65532:65532
COPY --from=builder /out/download-server /usr/local/bin/download-server
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/download-server"]
