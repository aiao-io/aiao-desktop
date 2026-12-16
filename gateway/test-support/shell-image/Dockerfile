# 远程终端实测用的 Linux 镜像（gateway/README.md「远程终端」：要 /bin/sh，不能声明数据卷）。
# CI 的 gateway job 从这里读出钉住 digest 的镜像去 docker pull，Dependabot 的 docker 生态负责升级。
# 不会被构建：CI 只拉取 FROM 指向的镜像本身。
FROM alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf
