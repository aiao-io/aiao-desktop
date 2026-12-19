# 远程终端实测用的 Linux 镜像（apps/gateway/DEVELOPMENT.md「远程终端」：要 /bin/sh，不能声明数据卷）。
# CI 的 gateway job 从这里读出钉住 digest 的镜像去 docker pull，Dependabot 的 docker 生态负责升级。
# 不会被构建：CI 只拉取 FROM 指向的镜像本身。
FROM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f
