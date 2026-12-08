# Built on the Raspberry Pi by install.sh (needs libpio-dev + pioasm, see deploy/setup.sh).
CFLAGS ?= -O2 -Wall -Wextra
CPPFLAGS += -I/usr/include/piolib
LDLIBS += -lpio -lm

motiond: motiond.c stepgen.pio.h
	$(CC) $(CFLAGS) $(CPPFLAGS) -o $@ motiond.c $(LDLIBS)

stepgen.pio.h: stepgen.pio
	pioasm -o c-sdk $< $@

clean:
	rm -f motiond stepgen.pio.h

.PHONY: clean
