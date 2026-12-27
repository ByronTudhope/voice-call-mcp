package main

import (
	"syscall"
	"unsafe"
)

func lock(file string) (func(), error) {
	name, err := syscall.UTF16PtrFromString(file)
	if err != nil {
		return nil, err
	}
	handle, err := syscall.CreateFile(name, syscall.GENERIC_WRITE, 0, nil, syscall.OPEN_ALWAYS, syscall.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		return nil, err
	}
	return func() { syscall.CloseHandle(handle) }, nil
}
func diskFree(root string) (uint64, error) {
	path, err := syscall.UTF16PtrFromString(root)
	if err != nil {
		return 0, err
	}
	var free uint64
	rc, _, e := syscall.NewLazyDLL("kernel32.dll").NewProc("GetDiskFreeSpaceExW").Call(uintptr(unsafe.Pointer(path)), uintptr(unsafe.Pointer(&free)), 0, 0)
	if rc == 0 {
		return 0, e
	}
	return free, nil
}
