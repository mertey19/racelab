FROM golang:1.25.7-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -o /lab .
FROM alpine:3.23.2
COPY --from=build /lab /lab
USER 65532
ENTRYPOINT ["/lab"]
