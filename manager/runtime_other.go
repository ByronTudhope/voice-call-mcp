//go:build !darwin

package main

import (
	"context"
	"errors"
)

func macVirtualization() (uint32, error) {
	return 0, errors.New("kern.hv_support is only available on macOS")
}

func ensureHomebrew(context.Context) error {
	return errors.New("Homebrew setup through macOS Installer is only available on macOS")
}
