package main

import (
	"runtime"

	"golang.org/x/sys/windows"
)

func windowsVirtualization() bool {
	return windows.IsProcessorFeaturePresent(windows.PF_VIRT_FIRMWARE_ENABLED) &&
		(runtime.GOARCH != "amd64" || windows.IsProcessorFeaturePresent(windows.PF_SECOND_LEVEL_ADDRESS_TRANSLATION))
}
