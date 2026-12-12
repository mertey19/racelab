package main

import (
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Windows PROCESS_MEMORY_COUNTERS uses SIZE_T for all eight byte counters.
type processMemoryCounters struct {
	size, pageFaults           uint32
	peakWorkingSet, workingSet uintptr
	quotaAndPagefile           [6]uintptr
}

var memoryInfo = windows.NewLazySystemDLL("kernel32.dll").NewProc("K32GetProcessMemoryInfo")

func cpuTime(v windows.Filetime) time.Duration {
	ticks := uint64(v.HighDateTime)<<32 | uint64(v.LowDateTime)
	return time.Duration(ticks) * 100 * time.Nanosecond
}

func readProcess() processSample {
	h := windows.CurrentProcess()
	var created, exit, kernel, user windows.Filetime
	if windows.GetProcessTimes(h, &created, &exit, &kernel, &user) != nil || memoryInfo.Find() != nil {
		return processSample{}
	}
	var counters processMemoryCounters
	counters.size = uint32(unsafe.Sizeof(counters))
	ok, _, _ := memoryInfo.Call(uintptr(h), uintptr(unsafe.Pointer(&counters)), uintptr(counters.size))
	if ok == 0 {
		return processSample{}
	}
	return processSample{time.Now(), cpuTime(kernel) + cpuTime(user), uint64(counters.workingSet)}
}
