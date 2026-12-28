//go:build !darwin

package main

import (
	"context"
	"errors"
)

func ensureHomebrew(context.Context) error {
	return errors.New("Homebrew setup through macOS Installer is only available on macOS")
}
