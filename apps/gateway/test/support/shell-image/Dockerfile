# 远程终端实测用的 Linux 镜像（apps/gateway/DEVELOPMENT.md「远程终端」：要 /bin/sh，不能声明数据卷）。
# CI 的 gateway job 从这里读出钉住 digest 的镜像去 docker pull，Dependabot 的 docker 生态负责升级。
# 不会被构建：CI 只拉取 FROM 指向的镜像本身。
FROM alpine:3.25@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
