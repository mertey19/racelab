package main

import (
	"errors"
	"math"
	"os"
	"runtime"
	"runtime/debug"
	"slices"
	"strings"
	"time"
)

type Config struct {
	Name, Method, Policy, Pattern, Fault, Group, Variant                                                                                           string
	Stock, Total, Users, Rate, Seconds, RampUp, RampDown, Timeout, Reads, Instances, Target, Delay, FaultAt, FaultFor, Probability, Repeat, Warmup int
	Weights                                                                                                                                        [3]int
	Seed                                                                                                                                           int64
	Cache, Duplicate, Barrier, Demo, External                                                                                                      bool
}

func limit() int { return min(256, max(8, runtime.GOMAXPROCS(0)*16)) }
func defaults() Config {
	return Config{Name: "Ticket rush", Method: "atomic", Policy: "round", Pattern: "constant",
		Stock: 10, Total: 1000, Users: min(limit(), 16), Rate: 100, Seconds: 30, RampUp: 5, RampDown: 2, Timeout: 2500, Instances: 3,
		Weights: [3]int{3, 2, 1}, Seed: 42, Target: 1, Delay: 350, FaultAt: 3, FaultFor: 6, Probability: 25, Repeat: 1}
}

var faults = []string{"", "offline", "latency", "database", "redis", "pause", "capacity", "network", "failure", "downstream"}

func (c Config) validate() error {
	if !slices.Contains([]string{"naive", "atomic", "pessimistic", "optimistic", "queue"}, c.Method) ||
		!slices.Contains([]string{"round", "least", "random", "weighted", "hash"}, c.Policy) ||
		!slices.Contains([]string{"constant", "ramp", "spike", "burst", "steps", "sine"}, c.Pattern) || !slices.Contains(faults, c.Fault) {
		return errors.New("unknown strategy, policy, traffic pattern or fault")
	}
	if c.Total < 1 || c.Total > 100000 || c.Stock < 0 || c.Stock > 100000 || c.Users < 1 || c.Users > limit() || c.Rate < 1 || c.Rate > 5000 || c.Seconds < 1 || c.Seconds > 1800 || c.Timeout < 50 || c.Timeout > 30000 || c.Reads < 0 || c.Reads > 100 || c.Instances < 1 || c.Instances > 3 || c.RampUp < 0 || c.RampDown < 0 || c.RampUp > 1800 || c.RampDown > 1800 || c.Repeat < 1 || c.Repeat > 10 || c.Warmup < 0 || c.Warmup > 60 || len(c.Name) > 100 || len(c.Variant) > 80 || len(c.Group) > 64 {
		return errors.New("workload outside limits")
	}
	for _, weight := range c.Weights {
		if weight < 1 || weight > 100 {
			return errors.New("weight must be 1–100")
		}
	}
	if c.Target < 0 || c.Target >= c.Instances || c.Delay < 0 || c.Delay > 10000 || c.FaultFor < 1 || c.FaultFor > 300 || c.FaultAt < 0 || c.FaultAt > 1800 || c.Probability < 0 || c.Probability > 100 {
		return errors.New("invalid fault settings")
	}
	if c.External && (c.Repeat != 1 || c.Warmup != 0 || c.Barrier) {
		return errors.New("external runs cannot be batched or synchronized")
	}
	if c.Barrier && (c.Total != 2 || c.Stock != 1 || c.Method != "naive") {
		return errors.New("barrier requires two naive requests for one ticket")
	}
	return nil
}
func (c Config) factor(seconds float64) float64 {
	if c.Demo {
		if seconds < 10 {
			return .25
		}
		return 1
	}
	multiplier := 1.
	switch c.Pattern {
	case "ramp":
		multiplier = min(1, seconds/float64(max(1, c.RampUp)), (float64(c.Seconds)-seconds)/float64(max(1, c.RampDown)))
	case "spike":
		if int(seconds)%10 < 8 {
			multiplier = .15
		}
	case "burst":
		if int(seconds*2)%4 != 0 {
			multiplier = .1
		}
	case "steps":
		multiplier = float64(min(5, 1+int(seconds)/3)) / 5
	case "sine":
		multiplier = .55 + .45*math.Sin(seconds*math.Pi/5)
	}
	return max(.05, multiplier)
}

type Metadata struct {
	OS, CPU, Memory, CPULimit, MemoryLimit, Go, Postgres, Commit string
	CPUs                                                         int
	Created                                                      time.Time
}

func readInfo(path, prefix string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return "N/A"
	}
	for line := range strings.SplitSeq(string(data), "\n") {
		if strings.HasPrefix(line, prefix) {
			return strings.TrimSpace(strings.TrimPrefix(line, prefix))
		}
	}
	return "N/A"
}
func metadata(version string) Metadata {
	commit := os.Getenv("GIT_COMMIT")
	if buildInfo, ok := debug.ReadBuildInfo(); ok {
		for _, setting := range buildInfo.Settings {
			if setting.Key == "vcs.revision" && commit == "" {
				commit = setting.Value
			}
		}
	}
	cpu := os.Getenv("PROCESSOR_IDENTIFIER")
	if cpu == "" {
		cpu = readInfo("/proc/cpuinfo", "model name")
	}
	return Metadata{runtime.GOOS + "/" + runtime.GOARCH, cpu, readInfo("/proc/meminfo", "MemTotal:"), readInfo("/sys/fs/cgroup/cpu.max", ""), readInfo("/sys/fs/cgroup/memory.max", ""), runtime.Version(), version, commit, runtime.NumCPU(), time.Now().UTC()}
}
