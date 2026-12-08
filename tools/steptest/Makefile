CFLAGS ?= -O2 -Wall -Wextra
CPPFLAGS += -I/usr/include/piolib
LDLIBS += -lpio -lm

sqgen: sqgen.c sqgen.pio.h
	$(CC) $(CFLAGS) $(CPPFLAGS) -o $@ sqgen.c $(LDLIBS)

sqgen.pio.h: sqgen.pio
	pioasm -o c-sdk $< $@

clean:
	rm -f sqgen sqgen.pio.h

.PHONY: clean
