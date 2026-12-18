// Built and run by ../run.mjs, which first generates views/ from the fixtures.
module xph-bench

go 1.24

require github.com/sijad/xph/packages/xph-go v0.0.0

replace github.com/sijad/xph/packages/xph-go => ../../packages/xph-go
