package main

import (
	"os"
	"strconv"
	"strings"
	"syscall"
	"time"
)

func readProcess() processSample {
	var usage syscall.Rusage
	if syscall.Getrusage(syscall.RUSAGE_SELF, &usage) != nil {
		return processSample{}
	}
	raw, err := os.ReadFile("/proc/self/statm")
	if err != nil {
		return processSample{}
	}
	fields := strings.Fields(string(raw))
	if len(fields) < 2 {
		return processSample{}
	}
	pages, err := strconv.ParseUint(fields[1], 10, 64)
	if err != nil {
		return processSample{}
	}
	return processSample{time.Now(), time.Duration(usage.Utime.Nano() + usage.Stime.Nano()), pages * uint64(os.Getpagesize())}
}
