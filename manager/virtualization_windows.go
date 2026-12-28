package main

import (
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"
)

func windowsVirtualization() bool {
	if windows.IsProcessorFeaturePresent(windows.PF_VIRT_FIRMWARE_ENABLED) &&
		(runtime.GOARCH != "amd64" || windows.IsProcessorFeaturePresent(windows.PF_SECOND_LEVEL_ADDRESS_TRANSLATION)) {
		return true
	}
	// A running Hyper-V host can mask the processor flags above.
	var details hypervisorDetails
	err := windows.NtQuerySystemInformation(windows.SystemHypervisorDetailInformation,
		unsafe.Pointer(&details), uint32(unsafe.Sizeof(details)), nil)
	return err == nil && details.canCreatePartitions()
}
