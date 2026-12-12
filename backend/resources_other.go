//go:build !windows && !linux

package main

func readProcess() processSample { return processSample{} }
